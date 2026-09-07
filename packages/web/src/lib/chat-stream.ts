import { useQueryClient } from "@tanstack/react-query";
import {
	type ChatControlRecordV1,
	type ChatStreamEvent,
	parseChatRecord,
	parseChatStreamBlock,
} from "@yellobook/server/chat-protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, parseApiResponse } from "@/lib/api-client";
import { queryKeys } from "@/lib/queries";

export type ChatStreamStatus = "backfilling" | "live" | "reconnecting" | "error";

export type ChatStreamState = {
	events: ChatStreamEvent[];
	/** Highest user-visible record sequence number; internal maintenance records are excluded. */
	latestSeqNum: number | null;
	status: ChatStreamStatus;
	error: Error | null;
	/** True when records exist before the earliest loaded window position. */
	hasEarlier: boolean;
	isLoadingEarlier: boolean;
	/** Fetch and prepend the previous history page. Stable identity; no-op while loading, exhausted, or torn down. */
	loadEarlier: () => void;
};

type ChatStreamData = Omit<ChatStreamState, "loadEarlier">;

const BACKFILL_PAGE_SIZE = 500;
const INITIAL_WINDOW = 200;
const EARLIER_PAGE = 200;

const initialData: ChatStreamData = {
	events: [],
	latestSeqNum: null,
	status: "backfilling",
	error: null,
	hasEarlier: false,
	isLoadingEarlier: false,
};

/** Exponential reconnect backoff matching the CLI follow loop: 1s, 2s, 4s, ... capped at 30s. */
export function reconnectDelayMs(failures: number) {
	return Math.min(30_000, 2 ** (Math.max(failures, 1) - 1) * 1000);
}

/** First record index of the initial window: the probed tail minus the window, floored at the stream start. */
export function initialWindowStart(tailSeqNum: number) {
	return Math.max(0, tailSeqNum - INITIAL_WINDOW);
}

/** One request per history page: everything between the previous page boundary and the loaded window. */
export function earlierPageRange(earliest: number) {
	const startIdx = Math.max(0, earliest - EARLIER_PAGE);
	return { startIdx, limit: earliest - startIdx };
}

/**
 * Control records carry ids only and act purely as invalidation signals: refetch the
 * sender-scoped REST state they point at. A missed event degrades to the 60s safety-net
 * polls on the permission hooks, never to wrong data.
 */
export function chatControlInvalidationKeys(control: ChatControlRecordV1): readonly (readonly string[])[] {
	switch (control.event) {
		case "stream.checkpoint":
			return [];
		case "permission.request.created":
		case "permission.request.updated":
			return [queryKeys.chats.permissionRequests(control.chatId)];
		case "permission.request.decided":
			return [queryKeys.chats.permissionRequests(control.chatId), queryKeys.chats.grants(control.chatId)];
		case "permission.grant.revoked":
			return [queryKeys.chats.grants(control.chatId)];
		case "policy.updated":
			return [queryKeys.chats.policy(control.chatId, control.senderAgentId)];
	}
}

function isTerminalApiError(error: unknown): error is ApiError {
	return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

function abortableSleep(ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		const finish = () => {
			signal.removeEventListener("abort", finish);
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(finish, ms);
		signal.addEventListener("abort", finish);
	});
}

function insertBySeqNum(events: ChatStreamEvent[], event: ChatStreamEvent) {
	const last = events.at(-1);
	if (!last || event.seqNum > last.seqNum) return [...events, event];
	const index = events.findIndex((candidate) => candidate.seqNum >= event.seqNum);
	return [...events.slice(0, index), event, ...events.slice(index)];
}

type ChatDeliveryMode = "backfill" | "follow" | "earlier";

/** Initial synchronization and live delivery may race REST state; explicitly older history cannot. */
export function shouldInvalidateChatControl(mode: ChatDeliveryMode): boolean {
	return mode !== "earlier";
}

async function listChatMessages(chatId: string, options: { startIdx: number; limit: number; signal?: AbortSignal }) {
	const page = await parseApiResponse(
		api.chats[":chatId"].messages.$get(
			{
				param: { chatId },
				query: {
					startIdx: String(options.startIdx),
					limit: String(options.limit),
				},
			},
			{ init: { signal: options.signal } },
		),
	);
	return {
		...page,
		data: page.data.map((record) => parseChatRecord(record.seqNum, record.body)),
	};
}

async function* readChatMessages(
	chatId: string,
	options: { startIdx: number; signal: AbortSignal },
): AsyncGenerator<ChatStreamEvent> {
	const response = await api.chats[":chatId"].messages.stream.$get(
		{
			param: { chatId },
			query: { startIdx: String(options.startIdx) },
		},
		{
			headers: { accept: "text/event-stream" },
			init: { signal: options.signal },
		},
	);
	yield* parseChatMessageResponse(response, options.signal);
}

/** Parse an SSE response body into chat records. Exported for focused stream-boundary tests. */
export async function* parseChatMessageResponse(
	response: Pick<Response, "body">,
	signal: AbortSignal,
): AsyncGenerator<ChatStreamEvent> {
	const reader = response.body?.getReader();
	if (!reader) throw new ApiError("Chat message stream has no response body", 502);

	const decoder = new TextDecoder();
	let buffer = "";
	try {
		while (!signal.aborted) {
			const { done, value } = await reader.read();
			buffer += decoder.decode(value, { stream: !done });
			buffer = buffer.replace(/\r\n/g, "\n");
			let boundary = buffer.indexOf("\n\n");
			while (boundary !== -1) {
				const event = parseChatStreamBlock(buffer.slice(0, boundary));
				buffer = buffer.slice(boundary + 2);
				if (event) yield event;
				boundary = buffer.indexOf("\n\n");
			}
			if (done) {
				const event = parseChatStreamBlock(buffer);
				if (event) yield event;
				return;
			}
		}
	} finally {
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}

/**
 * Read a chat's recent history and follow it live: a tail probe anchors an initial window on
 * the last records, bulk pages backfill it, then a long-lived SSE attachment reattaches after
 * every stream end with exponential backoff. Earlier history pages in on demand through
 * `loadEarlier`. Only auth/not-found errors are terminal. Message and invalid records
 * accumulate in order; control records never surface as thread items. Initial synchronization
 * and live controls invalidate REST state, while controls from explicitly loaded earlier history are skipped.
 */
export function useChatMessages(chatId: string | undefined, enabled = true): ChatStreamState {
	const queryClient = useQueryClient();
	const [state, setState] = useState<ChatStreamData>(initialData);
	const loadEarlierRef = useRef<(() => void) | null>(null);
	const loadEarlier = useCallback(() => {
		loadEarlierRef.current?.();
	}, []);

	useEffect(() => {
		setState(initialData);
		if (!chatId || !enabled) return;
		const abortController = new AbortController();
		const { signal } = abortController;
		const seen = new Set<number>();
		let nextStartIdx = 0;
		let earliest: number | null = null;
		let loadingEarlier = false;

		const patch = (partial: Partial<ChatStreamData>) => {
			if (!signal.aborted) setState((current) => ({ ...current, ...partial }));
		};
		const noteLatest = (seqNum: number) => {
			setState((current) =>
				signal.aborted
					? current
					: {
							...current,
							latestSeqNum: Math.max(current.latestSeqNum ?? -1, seqNum),
						},
			);
		};
		const deliver = (event: ChatStreamEvent, mode: ChatDeliveryMode) => {
			// Prepended history must never move the follow position; only forward delivery advances it.
			if (mode !== "earlier") nextStartIdx = Math.max(nextStartIdx, event.seqNum + 1);
			if (event.type !== "control" || event.control.event !== "stream.checkpoint") noteLatest(event.seqNum);
			if (event.type === "control") {
				// Initial backfill closes the race with previously loaded REST state. Only controls
				// from explicitly requested earlier history are known to predate synchronization.
				if (!shouldInvalidateChatControl(mode)) return;
				for (const queryKey of chatControlInvalidationKeys(event.control)) {
					void queryClient.invalidateQueries({ queryKey });
				}
				return;
			}
			if (seen.has(event.seqNum)) return;
			seen.add(event.seqNum);
			setState((current) =>
				signal.aborted ? current : { ...current, events: insertBySeqNum(current.events, event) },
			);
		};

		loadEarlierRef.current = () => {
			if (signal.aborted || loadingEarlier || earliest === null || earliest <= 0) return;
			loadingEarlier = true;
			patch({ isLoadingEarlier: true });
			const { startIdx, limit } = earlierPageRange(earliest);
			void (async () => {
				try {
					const page = await listChatMessages(chatId, {
						startIdx,
						limit,
						signal,
					});
					const latest = visibleChatTail(page);
					if (latest !== null) noteLatest(latest);
					for (const event of page.data) deliver(event, "earlier");
					earliest = startIdx;
					patch({ hasEarlier: startIdx > 0, isLoadingEarlier: false });
				} catch (cause) {
					if (signal.aborted) return;
					if (isTerminalApiError(cause)) {
						patch({ status: "error", error: cause, isLoadingEarlier: false });
						return;
					}
					// Transient failure: clear the spinner but keep hasEarlier so the reader can retry.
					patch({ isLoadingEarlier: false });
				} finally {
					loadingEarlier = false;
				}
			})();
		};

		void (async () => {
			// The window is anchored on a tail probe; without it neither backfill nor follow has a
			// start position, so transient probe failures retry here with the follow loop's backoff.
			let tailSeqNum: number | null = null;
			let probeFailures = 0;
			while (tailSeqNum === null) {
				try {
					const probe = await listChatMessages(chatId, {
						startIdx: Number.MAX_SAFE_INTEGER,
						limit: 1,
						signal,
					});
					tailSeqNum = probe.tail.seqNum;
					const latest = visibleChatTail(probe);
					if (latest !== null) noteLatest(latest);
				} catch (cause) {
					if (signal.aborted) return;
					if (isTerminalApiError(cause)) {
						patch({ status: "error", error: cause });
						return;
					}
					probeFailures += 1;
					await abortableSleep(reconnectDelayMs(probeFailures), signal);
					if (signal.aborted) return;
				}
			}
			const windowStart = initialWindowStart(tailSeqNum);
			earliest = windowStart;
			nextStartIdx = windowStart;
			patch({ hasEarlier: windowStart > 0 });

			// Backfill the window in bulk pages; transient failures fall through to the follow
			// loop, which replays the remainder over SSE with its own backoff. The follow position
			// advances only through delivered records, never a partial page's tail.
			try {
				while (tailSeqNum > 0) {
					const page = await listChatMessages(chatId, {
						startIdx: nextStartIdx,
						limit: BACKFILL_PAGE_SIZE,
						signal,
					});
					const latest = visibleChatTail(page);
					if (latest !== null) noteLatest(latest);
					for (const event of page.data) deliver(event, "backfill");
					const last = page.data.at(-1);
					if (!last || last.seqNum + 1 >= page.tail.seqNum) break;
				}
			} catch (cause) {
				if (signal.aborted) return;
				if (isTerminalApiError(cause)) {
					patch({ status: "error", error: cause });
					return;
				}
			}
			patch({ status: "live" });

			// Follow mode is a long-lived attachment: reattach after every stream end and stop
			// only on abort or a terminal auth/not-found error. A close that delivered nothing
			// gets a short pause so a misbehaving server cannot hot-loop the client.
			let failures = 0;
			while (!signal.aborted) {
				let delivered = false;
				try {
					for await (const event of readChatMessages(chatId, {
						startIdx: nextStartIdx,
						signal,
					})) {
						delivered = true;
						failures = 0;
						patch({ status: "live" });
						deliver(event, "follow");
					}
				} catch (cause) {
					if (signal.aborted) return;
					if (isTerminalApiError(cause)) {
						patch({ status: "error", error: cause });
						return;
					}
					failures += 1;
					patch({ status: "reconnecting" });
					await abortableSleep(reconnectDelayMs(failures), signal);
					continue;
				}
				if (!delivered) await abortableSleep(1000, signal);
			}
		})();

		return () => {
			loadEarlierRef.current = null;
			abortController.abort();
		};
	}, [chatId, enabled, queryClient]);

	return { ...state, loadEarlier };
}

/**
 * Latest known stream position per chat, for unread indicators on chats that are not open.
 * One cheap tail probe per chat: a startIdx at or past the tail returns an empty page plus
 * the tail position.
 */
export function chatTailQueryOptions(chatId: string) {
	return {
		queryKey: ["chats", "tail", chatId] as const,
		queryFn: async () => {
			const page = await listChatMessages(chatId, {
				startIdx: Number.MAX_SAFE_INTEGER,
				limit: 1,
			});
			return { ...page.tail, latestVisibleSeqNum: visibleChatTail(page) };
		},
		staleTime: 60_000,
		refetchInterval: 60_000,
	};
}

/** Older servers omit the semantic position; new servers explicitly return null for no visible history. */
export function visibleChatTail(page: { tail: { seqNum: number }; latestVisibleSeqNum?: number | null }) {
	return page.latestVisibleSeqNum === undefined
		? page.tail.seqNum > 0
			? page.tail.seqNum - 1
			: null
		: page.latestVisibleSeqNum;
}
