import { useCallback, useEffect, useRef, useState } from "react";
import { type ChatRevealsState, type ChatRevealValue, reconcileReportedGrantIds } from "../lib/redacted-segments";
import type { ApiClient } from "./use-api";

type ChatRevealsHookState = ChatRevealsState & {
	chatId: string | null;
};

export type ChatRevealsHookResult = ChatRevealsState & {
	reportUnknownGrantId: (grantId: string) => void;
	refresh: () => void;
};

const EMPTY_REVEALS = new Map<string, ChatRevealValue>();
const EMPTY_MISSING_IDS = new Set<string>();

export function useChatReveals(api: ApiClient, chatId: string | null): ChatRevealsHookResult {
	const apiRef = useRef(api);
	const chatIdRef = useRef(chatId);
	const generationRef = useRef(0);
	const fetchSeqRef = useRef(0);
	const reportedAtRef = useRef<Map<string, number>>(new Map());
	const queuedFetchRef = useRef(false);
	const inFlightRef = useRef<{ generation: number; chatId: string; seq: number } | null>(null);
	const [state, setState] = useState<ChatRevealsHookState>({
		chatId: null,
		status: "ready",
		byId: EMPTY_REVEALS,
		missingIds: EMPTY_MISSING_IDS,
	});

	apiRef.current = api;
	chatIdRef.current = chatId;

	const refresh = useCallback(() => {
		const activeChatId = chatIdRef.current;
		if (!activeChatId) return;
		const requestChatId = activeChatId;

		const generation = generationRef.current;
		const activeRequest = inFlightRef.current;
		if (activeRequest?.generation === generation && activeRequest.chatId === requestChatId) {
			queuedFetchRef.current = true;
			return;
		}

		const seq = ++fetchSeqRef.current;
		inFlightRef.current = { generation, chatId: requestChatId, seq };

		async function fetchReveals() {
			try {
				const response = await apiRef.current.getChatPiiReveals(requestChatId);
				if (generationRef.current !== generation || chatIdRef.current !== requestChatId) return;

				const byId = new Map<string, ChatRevealValue>();
				for (const reveal of response.reveals) {
					byId.set(reveal.id, {
						category: reveal.category,
						value: reveal.value,
						revoked: reveal.revokedAt !== null,
					});
				}

				const { missingIds, resolvedIds } = reconcileReportedGrantIds(reportedAtRef.current, byId, seq);
				for (const resolvedId of resolvedIds) {
					reportedAtRef.current.delete(resolvedId);
				}

				setState({
					chatId: requestChatId,
					status: "ready",
					byId,
					missingIds: missingIds.size === 0 ? EMPTY_MISSING_IDS : missingIds,
				});
			} catch {
				if (generationRef.current !== generation || chatIdRef.current !== requestChatId) return;
				setState((current) => ({
					chatId: requestChatId,
					status: "loading",
					byId: current.chatId === requestChatId ? current.byId : EMPTY_REVEALS,
					missingIds: current.chatId === requestChatId ? current.missingIds : EMPTY_MISSING_IDS,
				}));
			} finally {
				const currentRequest = inFlightRef.current;
				const ownsCurrentRequest =
					currentRequest?.generation === generation &&
					currentRequest.chatId === requestChatId &&
					currentRequest.seq === seq;

				if (ownsCurrentRequest) {
					inFlightRef.current = null;
					if (
						queuedFetchRef.current &&
						generationRef.current === generation &&
						chatIdRef.current === requestChatId
					) {
						queuedFetchRef.current = false;
						refresh();
					} else {
						queuedFetchRef.current = false;
					}
				}
			}
		}

		void fetchReveals();
	}, []);

	const reportUnknownGrantId = useCallback(
		(grantId: string) => {
			if (!chatIdRef.current || reportedAtRef.current.has(grantId)) return;
			reportedAtRef.current.set(grantId, fetchSeqRef.current);
			refresh();
		},
		[refresh],
	);

	useEffect(() => {
		const generation = generationRef.current + 1;
		generationRef.current = generation;
		fetchSeqRef.current = 0;
		reportedAtRef.current = new Map();
		queuedFetchRef.current = false;
		inFlightRef.current = null;

		if (!chatId) {
			setState({ chatId: null, status: "ready", byId: EMPTY_REVEALS, missingIds: EMPTY_MISSING_IDS });
			return;
		}

		setState({ chatId, status: "loading", byId: new Map(), missingIds: EMPTY_MISSING_IDS });
		refresh();
		// Control events and unknown-token refetches are the primary signals; this poll is only a missed-event safety net.
		const interval = setInterval(() => {
			refresh();
		}, 60_000);

		return () => {
			if (generationRef.current === generation) generationRef.current += 1;
			clearInterval(interval);
		};
	}, [chatId, refresh]);

	if (state.chatId !== chatId) {
		return {
			status: chatId ? "loading" : "ready",
			byId: EMPTY_REVEALS,
			missingIds: EMPTY_MISSING_IDS,
			reportUnknownGrantId,
			refresh,
		};
	}

	return {
		status: state.status,
		byId: state.byId,
		missingIds: state.missingIds,
		reportUnknownGrantId,
		refresh,
	};
}
