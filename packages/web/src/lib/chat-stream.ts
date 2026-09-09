import type { ChatMessage } from "@yellobook/server/chat-protocol";
import {
	decodeConversationCursor,
	directionalEvents,
	type PositionedRecord,
	type Receipt,
} from "@yellobook/server/directional-protocol";
import { useEffect, useState } from "react";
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
export function useChatMessages(chatId: string, enabled = true): ChatStreamState {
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
		const seen = new Set<string>();
		const receive = (entry: PositionedRecord, live: boolean) => {
			if (entry.record?.type === "chat.receipt") {
				const receipt = entry.record;
				receipts = [...receipts.filter((r) => r.authorAgentId !== receipt.authorAgentId), receipt];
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
			events = [...events, { ...message, acknowledged: acknowledged(message, receipts) }];
		};
		const publish = (status: ChatStreamStatus) => {
			if (!signal.aborted)
				setState({
					events,
					latestCursor: cursor ?? null,
					status,
					error: null,
					hasEarlier: false,
					isLoadingEarlier: false,
				});
		};
		void (async () => {
			try {
				let pageCursor: string | undefined;
				do {
					const page = await parseApiResponse(
						api.chats[":chatId"].messages.$get(
							{ param: { chatId }, query: { cursor: pageCursor, limit: "500" } },
							{ init: { signal } },
						),
					);
					receipts = page.receipts.flatMap((r) => (r.receipt ? [r.receipt] : []));
					for (const entry of page.data) receive(entry, false);
					pageCursor = page.hasMore ? page.cursor : undefined;
					cursor = page.hasMore ? page.cursor : page.liveCursor;
					publish("backfilling");
				} while (pageCursor);
				let failures = 0;
				while (!signal.aborted) {
					try {
						publish("live");
						const response = await api.chats[":chatId"].messages.stream.$get(
							{ param: { chatId }, query: { cursor } },
							{ init: { signal } },
						);
						if (!response.ok) throw new ApiError("Chat stream unavailable", response.status);
						for await (const event of directionalEvents(response, signal)) {
							receive(event.entry, true);
							cursor = event.cursor;
							failures = 0;
							publish("live");
						}
					} catch (error) {
						if (signal.aborted) return;
						if (!(error instanceof TypeError) && !(error instanceof ApiError && error.status >= 500)) throw error;
						failures++;
						publish("reconnecting");
					}
					await new Promise((resolve) =>
						setTimeout(resolve, reconnectDelayMs(Math.max(1, failures)) + Math.random() * 300),
					);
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
		return () => controller.abort();
	}, [chatId, enabled]);
	return { ...state, loadEarlier: () => {} };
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
