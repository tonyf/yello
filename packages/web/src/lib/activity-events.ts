import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { z } from "zod";
import { SERVER } from "@/components/agents/types";
import type { ActivityData, ActivityEntry } from "./activity";
import { loadChatPreviews, mergeMessages } from "./activity-chat-updates";
import { ApiError } from "./api-client";

const Hint = z.object({ chatIds: z.array(z.uuid()).max(200) });

type State = {
	viewerId?: string;
	authorization?: string;
	entries: ActivityEntry[];
	denied: string[];
	connected: boolean;
	isError: boolean;
};

const empty = (viewerId?: string): State => ({ viewerId, entries: [], denied: [], connected: false, isError: false });

/** Discover activity outside the viewport through the existing authorized viewer event stream. */
export function useActivityEvents(
	viewerId: string | undefined,
	head?: Pick<ActivityData, "authorizedSources">,
	headUpdatedAt = 0,
) {
	const qc = useQueryClient();
	const [state, setState] = useState(() => empty(viewerId));
	const [visible, setVisible] = useState(() => document.visibilityState !== "hidden");
	const allowed = head?.authorizedSources.filter((source) => source.kind === "chat").map((source) => source.id);
	const authorization = allowed ? JSON.stringify([headUpdatedAt, allowed]) : undefined;

	if (state.viewerId === viewerId && state.authorization !== authorization) {
		setState({ ...pruneSources(state, new Set(allowed)), authorization });
	}

	useEffect(() => {
		const changed = () => setVisible(document.visibilityState !== "hidden");
		document.addEventListener("visibilitychange", changed);

		return () => document.removeEventListener("visibilitychange", changed);
	}, []);

	useEffect(() => {
		if (!viewerId || !visible) return;
		const controller = new AbortController();
		const signal = controller.signal;
		const dirty = new Set<string>();
		let timer: ReturnType<typeof setTimeout> | undefined;
		let running = false;
		let repairNeeded = false;

		const source =
			typeof EventSource === "undefined"
				? undefined
				: new EventSource(`${SERVER}/api/chats/activity/events`, { withCredentials: true });

		const change = (update: (previous: State) => State) => {
			if (!signal.aborted)
				setState((previous) => update(previous.viewerId === viewerId ? previous : empty(viewerId)));
		};

		change(disconnected);

		async function refreshHead() {
			await qc.invalidateQueries(
				{ queryKey: ["activity", viewerId, "head"] },
				{ cancelRefetch: false, throwOnError: true },
			);
			const head = qc.getQueryData<ActivityData>(["activity", viewerId, "head"]);

			if (!head || signal.aborted) return;
			const allowed = new Set(head.authorizedSources.filter((s) => s.kind === "chat").map((s) => s.id));
			change((previous) => pruneSources(previous, allowed));
			await qc.invalidateQueries({ queryKey: ["activity-chat-previews", viewerId] }, { cancelRefetch: false });
		}

		async function readBatch(ids: string[]) {
			const { data } = await loadChatPreviews(ids, signal);

			if (signal.aborted) return;
			const returned = new Set(data.map((chat) => chat.chatId));
			const denied = ids.filter((id) => !returned.has(id));
			const unavailable = data.filter((chat) => !chat.available).map((chat) => chat.chatId);

			for (const id of unavailable) dirty.add(id);
			change((previous) => ({
				...previous,
				entries: latestPreviews(
					mergeMessages(
						previous.entries,
						data.flatMap((chat) => (chat.entry ? [chat.entry] : [])),
					).filter((entry) => !denied.includes(entry.source.id)),
				),
				denied: [...new Set([...previous.denied.filter((id) => !returned.has(id)), ...denied])],
				isError: unavailable.length > 0,
			}));

			return unavailable.length > 0;
		}

		function schedule(delay = 100) {
			if (!signal.aborted && !running && timer === undefined && (dirty.size || repairNeeded))
				timer = setTimeout(() => void flush(), delay);
		}

		async function readBatches(ids: string[]) {
			let failed = false;

			for (let offset = 0; offset < ids.length && !signal.aborted; offset += 100) {
				failed = (await readBatch(ids.slice(offset, offset + 100))) || failed;
			}

			return failed;
		}

		function handleError(error: Error) {
			if (error instanceof ApiError && [401, 403].includes(error.status)) {
				change(() => ({ ...empty(viewerId), isError: true }));
				source?.close();
				controller.abort();
				void qc.invalidateQueries({ queryKey: ["activity", viewerId, "head"] });
			} else {
				change((previous) => ({ ...previous, isError: true }));
			}
		}

		async function flush() {
			timer = undefined;
			running = true;
			let failed = false;
			const ids = [...dirty];
			dirty.clear();
			const repair = repairNeeded;
			repairNeeded = false;

			try {
				if (repair) await refreshHead();
				failed = await readBatches(ids);
				change((previous) => ({ ...previous, isError: failed || !previous.connected }));
			} catch (error) {
				if (signal.aborted) return;
				failed = true;

				for (const id of ids) dirty.add(id);
				repairNeeded ||= repair;
				handleError(error instanceof Error ? error : new Error(String(error)));
			} finally {
				running = false;
				schedule(failed ? 15_000 : 100);
			}
		}

		const repair = () => {
			repairNeeded = true;
			schedule();
		};

		source?.addEventListener("ready", () => {
			change((previous) => ({ ...previous, connected: true, isError: false }));
			repair();
		});
		source?.addEventListener("error", () => change((previous) => ({ ...previous, connected: false, isError: true })));
		source?.addEventListener("resync", repair);
		source?.addEventListener("chats_changed", repair);
		source?.addEventListener("chat_activity", (event: MessageEvent<string>) => {
			try {
				for (const id of Hint.parse(JSON.parse(event.data)).chatIds) dirty.add(id);
				schedule();
			} catch {
				repair();
			}
		});
		const repairTimer = setInterval(repair, 300_000);

		return () => {
			controller.abort();
			source?.close();
			clearTimeout(timer);
			clearInterval(repairTimer);
		};
	}, [viewerId, visible, qc]);

	const current = state.viewerId === viewerId ? state : empty(viewerId);

	return { ...current, connected: visible && current.connected };
}

function latestPreviews(entries: ActivityEntry[]) {
	return [...new Map(entries.map((entry) => [entry.source.id, entry])).values()];
}

function disconnected(previous: State): State {
	return { ...previous, connected: false };
}

/** The head prunes old tail caches; authorized event previews may discover chats before the next head. */
export function mergeAuthorizedChatUpdates(
	head: Pick<ActivityData, "authorizedSources"> | undefined,
	events: ActivityEntry[],
	tails: ActivityEntry[],
) {
	const allowed = new Set([
		...(head?.authorizedSources.filter((source) => source.kind === "chat").map((source) => source.id) ?? []),
		...events.map((entry) => entry.source.id),
	]);

	return mergeMessages(
		events,
		tails.filter((entry) => allowed.has(entry.source.id)),
	);
}

function pruneSources(previous: State, allowed: Set<string>): State {
	return {
		...previous,
		entries: previous.entries.filter((entry) => allowed.has(entry.source.id)),
		denied: [
			...new Set([
				...previous.denied.filter((id) => !allowed.has(id)),
				...previous.entries.filter((entry) => !allowed.has(entry.source.id)).map((entry) => entry.source.id),
			]),
		],
	};
}
