import { useEffect, useState } from "react";
import type { ChatRevealsState, ChatRevealValue } from "../lib/redacted-segments";
import type { ApiClient } from "./use-api";

type ChatRevealsHookState = ChatRevealsState & {
	chatId: string | null;
};

const EMPTY_REVEALS = new Map<string, ChatRevealValue>();

export function useChatReveals(api: ApiClient, chatId: string | null): ChatRevealsState {
	const [state, setState] = useState<ChatRevealsHookState>({
		chatId: null,
		status: "ready",
		byId: EMPTY_REVEALS,
	});

	useEffect(() => {
		if (!chatId) {
			setState({ chatId: null, status: "ready", byId: new Map() });
			return;
		}

		let cancelled = false;
		let requestSeq = 0;
		const activeChatId = chatId;

		setState({ chatId: activeChatId, status: "loading", byId: new Map() });

		async function fetchReveals() {
			const seq = ++requestSeq;
			try {
				const response = await api.getChatPiiReveals(activeChatId);
				if (cancelled || seq !== requestSeq) return;

				const byId = new Map<string, { category: string; value: string | null }>();
				for (const reveal of response.reveals) {
					byId.set(reveal.id, { category: reveal.category, value: reveal.value });
				}
				setState({ chatId: activeChatId, status: "ready", byId });
			} catch {
				if (cancelled || seq !== requestSeq) return;
				setState((current) => ({ chatId: activeChatId, status: "loading", byId: current.byId }));
			}
		}

		void fetchReveals();
		const interval = setInterval(() => {
			void fetchReveals();
		}, 5000);

		return () => {
			cancelled = true;
			clearInterval(interval);
		};
	}, [api, chatId]);

	if (state.chatId !== chatId) {
		return chatId ? { status: "loading", byId: EMPTY_REVEALS } : { status: "ready", byId: EMPTY_REVEALS };
	}

	return { status: state.status, byId: state.byId };
}
