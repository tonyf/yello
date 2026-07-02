import { createContext, type ReactNode, useContext, useMemo } from "react";
import type { PiiCategory } from "@/components/agents/types";
import { useChatPiiReveals } from "@/lib/queries";

export type ChatRevealValue = {
	category: PiiCategory;
	value: string | null;
};

export type ChatRevealsContextValue = {
	status: "loading" | "ready";
	byId: Map<string, ChatRevealValue>;
};

const EMPTY_REVEALS = new Map<string, ChatRevealValue>();

export const ChatRevealsContext = createContext<ChatRevealsContextValue>({
	status: "ready",
	byId: EMPTY_REVEALS,
});

export function useChatReveals() {
	return useContext(ChatRevealsContext);
}

export function ChatRevealsProvider({ chatId, children }: { chatId: string | undefined; children: ReactNode }) {
	const reveals = useChatPiiReveals(chatId);
	const byId = useMemo(() => {
		const next = new Map<string, ChatRevealValue>();
		for (const reveal of reveals.data?.reveals ?? []) {
			next.set(reveal.id, { category: reveal.category, value: reveal.value });
		}
		return next;
	}, [reveals.data]);

	// A failed fetch stays in the neutral "loading" presentation: an empty "ready" map would make
	// every grant chip claim the value was revoked, which the client can't actually know.
	const status = chatId && (reveals.isPending || reveals.isError) ? "loading" : "ready";

	return <ChatRevealsContext.Provider value={{ status, byId }}>{children}</ChatRevealsContext.Provider>;
}
