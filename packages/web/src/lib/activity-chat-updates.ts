import { useQuery, useQueryClient } from "@tanstack/react-query";
import { decodeConversationCursor } from "@yellobook/server/directional-protocol";
import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { ActivityEntry } from "./activity";
import { streamVisibleChats, type ChatSubscriptionSeed } from "./activity-chat-stream";
import { api, ApiError, parseApiResponse } from "./api-client";
import { pause, retryableChatError } from "./chat-stream";

export async function loadChatPreviews(chatIds: string[], signal?: AbortSignal) {
	return parseApiResponse(api.activity.chats.$post({ json: { chatIds } }, { init: { signal } }));
}

type Preview = Awaited<ReturnType<typeof loadChatPreviews>>["data"][number];

const EMPTY: Preview[] = [];

const ACTIVE_MS = 60_000;

function useVisibilityClock() {
	const [now, setNow] = useState(Date.now);
	const [visible, setVisible] = useState(() => document.visibilityState !== "hidden");
	useEffect(() => {
		const changed = () => {
			setVisible(document.visibilityState !== "hidden");
			setNow(Date.now());
		};

		document.addEventListener("visibilitychange", changed);
		const timer = setInterval(() => setNow(Date.now()), 5_000);

		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", changed);
		};
	}, []);

	return { now, visible };
}

function activeChats(snapshots: Preview[], received: ActivityEntry[], now: number): ChatSubscriptionSeed[] {
	const latest = new Map(received.map((entry) => [entry.source.id, entry]));

	return snapshots.flatMap((chat) => {
		const pushed = latest.get(chat.chatId);
		const entry = pushed && (!chat.entry || pushed.occurredAt > chat.entry.occurredAt) ? pushed : chat.entry;

		return chat.available && chat.cursor && entry && Date.parse(entry.occurredAt) > now - ACTIVE_MS
			? [{ chatId: chat.chatId, cursor: chat.cursor, entry }]
			: [];
	});
}

type StreamState = {
	viewerId?: string;
	key: string;
	entries: ActivityEntry[];
	connected: boolean;
	denied: string[];
	isError: boolean;
};

const emptyStream = (viewerId?: string, key = ""): StreamState => ({
	viewerId,
	key,
	entries: [],
	connected: false,
	denied: [],
	isError: false,
});

function useVisibleChatStream(
	viewerId: string | undefined,
	seeds: ChatSubscriptionSeed[],
	enabled: boolean,
	state: StreamState,
	snapshots: Preview[],
	refreshVersion: number,
	setState: Dispatch<SetStateAction<StreamState>>,
) {
	const qc = useQueryClient();
	const seedsRef = useRef(seeds);
	const resume = useRef<{ viewerId?: string; cursors: Map<string, string> }>({ viewerId, cursors: new Map() });
	useLayoutEffect(() => {
		seedsRef.current = seeds;

		if (resume.current.viewerId !== viewerId) resume.current = { viewerId, cursors: new Map() };

		for (const chat of snapshots) {
			if (!chat.cursor) continue;
			const old = resume.current.cursors.get(chat.chatId);

			if (!old || cursorLayout(old) !== cursorLayout(chat.cursor))
				resume.current.cursors.set(chat.chatId, chat.cursor);
		}
	}, [seeds, snapshots, viewerId]);

	// Positions change during delivery; only changes to the subscribed sources/layout reconnect.
	const key = enabled
		? JSON.stringify(
				seeds.map((chat) => ({
					id: chat.chatId,
					streams: decodeConversationCursor(chat.cursor).directions.map((d) => d.streamId),
				})),
			)
		: "[]";

	useEffect(() => {
		if (!viewerId || key === "[]") return;

		let selected = seedsRef.current.map((chat) => ({
			...chat,
			cursor: resume.current.cursors.get(chat.chatId) ?? chat.cursor,
		}));

		const controller = new AbortController();
		const signal = controller.signal;

		const connection = (connected: boolean) => {
			if (!signal.aborted)
				setState((previous) => ({
					...(previous.viewerId === viewerId ? previous : emptyStream(viewerId)),
					key,
					connected,
					denied: [],
					isError: connected ? false : previous.isError,
				}));
		};

		const message = (entry: ActivityEntry) => {
			if (!signal.aborted)
				setState((previous) => ({
					viewerId,
					key,
					connected: true,
					denied: [],
					isError: false,
					entries: mergeMessages(previous.viewerId === viewerId ? previous.entries : [], [entry]),
				}));
		};

		const failed = (accessChanged: boolean) => {
			setState((previous) => ({
				...(previous.viewerId === viewerId ? previous : emptyStream(viewerId)),
				key,
				connected: false,
				isError: true,
				denied: accessChanged ? selected.map((chat) => chat.chatId) : [],
			}));

			if (accessChanged) void qc.invalidateQueries({ queryKey: ["activity-chat-previews", viewerId] });

			return accessChanged;
		};

		const refreshSeeds = async () => {
			selected = await resetChatSeeds(selected, signal);

			if (signal.aborted) return;

			for (const chat of selected) resume.current.cursors.set(chat.chatId, chat.cursor);
			setState((previous) => ({
				...previous,
				entries: mergeMessages(
					previous.entries,
					selected.map((chat) => chat.entry),
				),
			}));
		};

		const progress = (id: string, cursor: string) => {
			if (!signal.aborted) resume.current.cursors.set(id, cursor);
		};

		const run = async () => {
			let failures = 0;

			while (!signal.aborted) {
				try {
					if (failures) {
						// A terminal cursor/protocol failure cannot resume the same cursor forever.
						await refreshSeeds();
					}

					await streamVisibleChats(selected, signal, { connection, message, progress });

					return;
				} catch (error) {
					if (signal.aborted || failed(error instanceof ApiError && [401, 403].includes(error.status))) return;
					await pause(Math.min(30_000, 15_000 * ++failures), signal);
				}
			}
		};

		void run();

		return () => controller.abort();
	}, [viewerId, key, qc, setState, refreshVersion]);

	const current = state.viewerId === viewerId && state.key === key && key !== "[]";

	return { ...state, connected: current && state.connected, isError: current && state.isError };
}

/** Wait for scrolling to settle; coalesce subscription and preview reads to at most one change per two seconds. */
function useSettledChatIds(ids: string[]) {
	const requested = JSON.stringify([...new Set(ids)].sort());
	const [settled, setSettled] = useState("[]");
	const lastChange = useRef(0);
	useEffect(() => {
		if (requested === settled) return;
		const delay = Math.max(350, lastChange.current + 2_000 - Date.now());

		const timer = setTimeout(() => {
			lastChange.current = Date.now();
			setSettled(requested);
		}, delay);

		return () => clearTimeout(timer);
	}, [requested, settled]);

	return settled;
}

export function useActivityChatUpdates(
	viewerId: string | undefined,
	visibleIds: string[],
	enabled: boolean,
	refreshVersion = 0,
) {
	const { now, visible } = useVisibilityClock();
	const idsKey = useSettledChatIds(visibleIds);
	const ids: string[] = JSON.parse(idsKey);

	const query = useQuery({
		queryKey: ["activity-chat-previews", viewerId, idsKey],
		queryFn: ({ signal }) => loadChatPreviews(JSON.parse(idsKey), signal),
		enabled: !!viewerId && enabled && visible && ids.length > 0,
		staleTime: 10_000,
		gcTime: 30_000,
		refetchInterval: 15_000,
		refetchIntervalInBackground: false,
		retry: (count, error) => count < 1 && retryableChatError(error),
	});

	const snapshots = query.data?.data ?? EMPTY;
	// Recent pushed timestamps keep an actively talking chat subscribed without polling its history.
	const [state, setState] = useState(() => emptyStream(viewerId));
	const current = state.viewerId === viewerId ? state.entries : [];
	const active = activeChats(snapshots, current, now).sort((a, b) => a.chatId.localeCompare(b.chatId));

	const stream = useVisibleChatStream(
		viewerId,
		active,
		enabled && visible,
		state,
		snapshots,
		refreshVersion,
		setState,
	);

	const denied = query.data ? ids.filter((id) => !snapshots.some((chat) => chat.chatId === id)) : [];
	const blocked = new Set([...denied, ...stream.denied]);

	const entries = mergeMessages(
		snapshots.flatMap((chat) => (chat.entry ? [chat.entry] : [])),
		current,
	).filter((entry) => !blocked.has(entry.source.id));

	return {
		entries,
		denied: [...blocked],
		connected: stream.connected,
		activeChatIds: active.map((chat) => chat.chatId),
		isError: query.isError || stream.isError,
	};
}

export function mergeMessages(previous: ActivityEntry[], next: ActivityEntry[]) {
	return [...new Map([...previous, ...next].map((entry) => [entry.id, entry])).values()].sort(
		(a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id),
	);
}

function cursorLayout(cursor: string) {
	return JSON.stringify(decodeConversationCursor(cursor).directions.map((d) => d.streamId));
}

async function resetChatSeeds(selected: ChatSubscriptionSeed[], signal: AbortSignal): Promise<ChatSubscriptionSeed[]> {
	const { data } = await loadChatPreviews(
		selected.map((chat) => chat.chatId),
		signal,
	);

	return selected.map((chat) => {
		const fresh = data.find((preview) => preview.chatId === chat.chatId);

		if (!fresh) throw new ApiError("Chat access changed", 403);

		if (!fresh.available || !fresh.cursor || !fresh.entry) throw new ApiError("Chat snapshot unavailable", 503);

		return { chatId: chat.chatId, cursor: fresh.cursor, entry: fresh.entry };
	});
}
