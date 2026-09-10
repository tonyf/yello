import type { ChatMessage } from "@yellobook/server/chat-protocol";
import {
	DirectionalStreamError,
	decodeConversationCursor,
	directionalEvents,
	type PositionedRecord,
	type Receipt,
} from "@yellobook/server/directional-protocol";
import { useEffect, useRef, useState } from "react";
import { ApiError, api, parseApiResponse } from "@/lib/api-client";

export type ChatStreamStatus = "backfilling" | "live" | "reconnecting" | "error";

export type ConversationMessage = {
	type: "message";
	id: string;
	position: string;
	generation: string;
	streamId: string;
	message: ChatMessage;
	live: boolean;
	acknowledged: boolean;
};

export type ChatStreamState = {
	events: ConversationMessage[];
	latestCursor: string | null;
	status: ChatStreamStatus;
	error: Error | null;
	hasEarlier: boolean;
	isLoadingEarlier: boolean;
	loadEarlier: () => void;
};

export function reconnectDelayMs(failures: number) {
	return Math.min(30000, 1000 * 2 ** Math.max(0, failures - 1));
}

export function messageKey(entry: PositionedRecord) {
	return `${entry.direction.streamId}:${entry.direction.generation}:${entry.position}`;
}

export function acknowledged(
	entry: Pick<ConversationMessage, "streamId" | "generation" | "position">,
	receipts: Receipt[],
) {
	return receipts.some(
		(r) =>
			r.peerStreamId === entry.streamId &&
			r.peerGeneration === entry.generation &&
			BigInt(r.nextPosition) > BigInt(entry.position),
	);
}

export function mergeReceipt(receipts: Receipt[], receipt: Receipt): Receipt[] {
	const sameSource = (current: Receipt) =>
		current.authorAgentId === receipt.authorAgentId &&
		current.peerStreamId === receipt.peerStreamId &&
		current.peerGeneration === receipt.peerGeneration;

	const current = receipts.find(sameSource);

	if (current && BigInt(current.nextPosition) > BigInt(receipt.nextPosition)) return receipts;

	return [...receipts.filter((value) => !sameSource(value)), receipt];
}

export function useChatMessages(chatId: string, enabled = true): ChatStreamState {
	const loadEarlier = useRef<() => void>(() => {});

	const [state, setState] = useState<Omit<ChatStreamState, "loadEarlier">>({
		events: [],
		latestCursor: null,
		status: "backfilling",
		error: null,
		hasEarlier: false,
		isLoadingEarlier: false,
	});

	useEffect(() => {
		if (!enabled) return;

		const controller = new AbortController(),
			signal = controller.signal;

		let events: ConversationMessage[] = [],
			receipts: Receipt[] = [],
			cursor: string | undefined;

		let before: string | undefined;

		let hasEarlier = false,
			loadingEarlier = false;

		const seen = new Set<string>();

		const receive = (entry: PositionedRecord, live: boolean, prepend = false) => {
			if (entry.record?.type === "chat.receipt") {
				const receipt = entry.record;
				receipts = mergeReceipt(receipts, receipt);
				events = events.map((e) => ({ ...e, acknowledged: acknowledged(e, receipts) }));
			}

			if (entry.record?.type !== "chat.message" || seen.has(messageKey(entry))) return;
			seen.add(messageKey(entry));

			const message = {
				type: "message" as const,
				id: messageKey(entry),
				position: entry.position,
				generation: entry.direction.generation,
				streamId: entry.direction.streamId,
				message: entry.record.message,
				live,
				acknowledged: false,
			};

			const received = { ...message, acknowledged: acknowledged(message, receipts) };
			events = prepend ? [received, ...events] : [...events, received];
		};

		const publish = (status: ChatStreamStatus) => {
			if (!signal.aborted)
				setState({
					events,
					latestCursor: cursor ?? null,
					status,
					error: null,
					hasEarlier,
					isLoadingEarlier: loadingEarlier,
				});
		};

		const history = async (position: string) => {
			let failures = 0;

			for (;;) {
				signal.throwIfAborted();

				try {
					return await parseApiResponse(
						api.chats[":chatId"].messages.$get(
							{ param: { chatId }, query: { before: position, limit: "100" } },
							{ init: { signal } },
						),
					);
				} catch (error) {
					if (signal.aborted || !retryableChatError(error)) throw error;
					await pause(retryDelay(error, ++failures), signal);
				}
			}
		};

		loadEarlier.current = () => {
			if (!before || !hasEarlier || loadingEarlier || signal.aborted) return;
			loadingEarlier = true;
			publish("live");
			void history(before)
				.then((page) => {
					if (signal.aborted) return;

					for (const entry of [...page.data].reverse()) receive(entry, false, true);
					before = page.cursor;
					hasEarlier = page.hasMore;
					loadingEarlier = false;
					publish("live");
				})
				.catch((error) => {
					loadingEarlier = false;

					if (!signal.aborted) {
						controller.abort();
						hasEarlier = false;
						setState((previous) => ({
							...previous,
							status: "error",
							hasEarlier: false,
							isLoadingEarlier: false,
							error,
						}));
					}
				});
		};

		let failures = 0;

		async function consumeStream() {
			const response = await api.chats[":chatId"].messages.stream.$get(
				{ param: { chatId }, query: { cursor } },
				{ init: { signal, headers: { Accept: "text/event-stream" } } },
			);

			if (!response.ok) throw new ApiError("Chat stream unavailable", response.status);

			for await (const event of directionalEvents(response, signal)) {
				receive(event.entry, true);
				cursor = event.cursor;
				failures = 0;
				publish("live");
			}
		}

		publish("backfilling");
		void (async () => {
			try {
				const page = await history("tail");
				receipts = page.receipts.flatMap((r) => (r.receipt ? [r.receipt] : []));

				for (const entry of page.data) receive(entry, false);
				before = page.cursor;
				hasEarlier = page.hasMore;
				cursor = page.liveCursor;

				while (!signal.aborted) {
					try {
						publish("live");

						await consumeStream();
					} catch (error) {
						if (signal.aborted) return;

						if (!retryableChatError(error)) throw error;
						failures++;
						publish("reconnecting");
						await pause(retryDelay(error, failures), signal);
						continue;
					}

					await pause(reconnectDelayMs(Math.max(1, failures)), signal);
				}
			} catch (error) {
				if (!signal.aborted)
					setState((s) => ({
						...s,
						status: "error",
						error: error instanceof Error ? error : new Error(String(error)),
					}));
			}
		})();

		return () => {
			controller.abort();
			loadEarlier.current = () => {};
		};
	}, [chatId, enabled]);

	return { ...state, loadEarlier: () => loadEarlier.current() };
}

export function chatTailQueryOptions(chatId: string) {
	return {
		queryKey: ["chats", "tail", chatId] as const,
		queryFn: async () => {
			const page = await parseApiResponse(
				api.chats[":chatId"].messages.$get({ param: { chatId }, query: { limit: "1" } }),
			);

			return { cursor: page.activityCursor };
		},
		staleTime: 60000,
		refetchInterval: 60000,
	};
}

export function cursorHasUnread(current: string, seen: string | null) {
	try {
		const tail = decodeConversationCursor(current),
			old = seen ? decodeConversationCursor(seen) : null;

		return tail.directions.some((d) => {
			const previous = old?.directions.find((p) => p.streamId === d.streamId && p.generation === d.generation);

			return BigInt(d.position) > BigInt(previous?.position ?? "0");
		});
	} catch {
		return true;
	}
}

export function retryableChatError(cause: unknown): boolean {
	return (
		cause instanceof TypeError ||
		(cause instanceof DirectionalStreamError && cause.retryable) ||
		(cause instanceof ApiError && ([408, 425, 429].includes(cause.status) || cause.status >= 500))
	);
}

function retryDelay(cause: unknown, failures: number) {
	return Math.max(reconnectDelayMs(failures), cause instanceof ApiError ? (cause.retryAfterSeconds ?? 0) * 1000 : 0);
}

function pause(ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		if (signal.aborted) return resolve();

		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};

		const timer = setTimeout(done, ms);
		signal.addEventListener("abort", done, { once: true });
	});
}
