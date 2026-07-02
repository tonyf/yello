import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { PiiCategory } from "@/components/agents/types";
import { useChatPiiReveals } from "@/lib/queries";

export type ChatRevealValue = {
	category: PiiCategory;
	value: string | null;
	revoked: boolean;
};

export type ChatRevealsContextValue = {
	status: "loading" | "ready";
	byId: Map<string, ChatRevealValue>;
	/** Ids reported unknown that are STILL missing after a completed refetch; safe to present as revoked. */
	missingIds: ReadonlySet<string>;
	/** Report a grant id rendered while absent from a ready map; triggers one refetch per id. */
	reportUnknownGrantId: (grantId: string) => void;
};

const EMPTY_REVEALS = new Map<string, ChatRevealValue>();
const EMPTY_MISSING_IDS = new Set<string>();
const noopReportUnknownGrantId = () => {};

export const ChatRevealsContext = createContext<ChatRevealsContextValue>({
	status: "ready",
	byId: EMPTY_REVEALS,
	missingIds: EMPTY_MISSING_IDS,
	reportUnknownGrantId: noopReportUnknownGrantId,
});

export function useChatReveals() {
	return useContext(ChatRevealsContext);
}

export function ChatRevealsProvider({ chatId, children }: { chatId: string | undefined; children: ReactNode }) {
	const reveals = useChatPiiReveals(chatId);
	const chatIdRef = useRef(chatId);
	const dataUpdatedAtRef = useRef(reveals.dataUpdatedAt);
	const refetchRef = useRef(reveals.refetch);
	const reportedIdsRef = useRef<Set<string>>(new Set());
	const reportedAtRef = useRef<Map<string, number>>(new Map());
	const [missingState, setMissingState] = useState<{ chatId: string | undefined; ids: ReadonlySet<string> }>(() => ({
		chatId,
		ids: EMPTY_MISSING_IDS,
	}));

	if (chatIdRef.current !== chatId) {
		chatIdRef.current = chatId;
		reportedIdsRef.current = new Set();
		reportedAtRef.current = new Map();
	}
	dataUpdatedAtRef.current = reveals.dataUpdatedAt;
	refetchRef.current = reveals.refetch;

	const byId = useMemo(() => {
		const next = new Map<string, ChatRevealValue>();
		for (const reveal of reveals.data?.reveals ?? []) {
			next.set(reveal.id, { category: reveal.category, value: reveal.value, revoked: reveal.revokedAt !== null });
		}
		return next;
	}, [reveals.data]);

	// A failed fetch stays in the neutral "loading" presentation: an empty "ready" map would make
	// every grant chip claim the value was revoked, which the client can't actually know.
	const status: ChatRevealsContextValue["status"] =
		chatId && (reveals.isPending || reveals.isError) ? "loading" : "ready";

	const reportUnknownGrantId = useCallback((grantId: string) => {
		if (!chatIdRef.current || reportedIdsRef.current.has(grantId)) return;
		reportedIdsRef.current.add(grantId);
		reportedAtRef.current.set(grantId, dataUpdatedAtRef.current);
		void refetchRef.current();
	}, []);

	useEffect(() => {
		setMissingState({ chatId, ids: EMPTY_MISSING_IDS });
	}, [chatId]);

	useEffect(() => {
		if (status !== "ready") return;

		const nextMissing = new Set<string>();
		for (const id of Array.from(reportedIdsRef.current)) {
			const reveal = byId.get(id);
			if (reveal && (reveal.value !== null || reveal.revoked)) {
				reportedIdsRef.current.delete(id);
				reportedAtRef.current.delete(id);
			} else if (!reveal && reveals.dataUpdatedAt > (reportedAtRef.current.get(id) ?? 0)) {
				nextMissing.add(id);
			}
		}

		setMissingState((current) => {
			const nextIds = nextMissing.size === 0 ? EMPTY_MISSING_IDS : nextMissing;
			if (current.chatId === chatId && setsEqual(current.ids, nextIds)) return current;
			return { chatId, ids: nextIds };
		});
	}, [byId, chatId, reveals.dataUpdatedAt, status]);

	const missingIds = missingState.chatId === chatId ? missingState.ids : EMPTY_MISSING_IDS;
	const value = useMemo(
		() => ({ status, byId, missingIds, reportUnknownGrantId }),
		[status, byId, missingIds, reportUnknownGrantId],
	);

	return <ChatRevealsContext.Provider value={value}>{children}</ChatRevealsContext.Provider>;
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>) {
	if (a.size !== b.size) return false;
	for (const value of a) {
		if (!b.has(value)) return false;
	}
	return true;
}
