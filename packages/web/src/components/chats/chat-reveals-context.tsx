import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { PiiCategory } from "@/components/agents/types";
import { useChatGrants } from "@/lib/queries";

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
	return (
		<ChatRevealsForChat key={chatId} chatId={chatId}>
			{children}
		</ChatRevealsForChat>
	);
}

function ChatRevealsForChat({ chatId, children }: { chatId: string | undefined; children: ReactNode }) {
	const reveals = useChatGrants(chatId);
	const { dataUpdatedAt, refetch } = reveals;
	const reportedIds = useRef(new Set<string>());
	const [reportedAt, setReportedAt] = useState<ReadonlyMap<string, number>>(() => new Map());

	const byId = useMemo(() => {
		const next = new Map<string, ChatRevealValue>();

		for (const grant of reveals.data ?? []) {
			next.set(grant.id, { category: grant.category, value: grant.value, revoked: grant.revokedAt !== null });
		}

		return next;
	}, [reveals.data]);

	// A failed fetch stays in the neutral "loading" presentation: an empty "ready" map would make
	// every grant chip claim the value was revoked, which the client can't actually know.
	const status: ChatRevealsContextValue["status"] =
		chatId && (reveals.isPending || reveals.isError) ? "loading" : "ready";

	const reportUnknownGrantId = useCallback(
		(grantId: string) => {
			if (!chatId || reportedIds.current.has(grantId)) return;
			reportedIds.current.add(grantId);
			setReportedAt((current) => new Map(current).set(grantId, dataUpdatedAt));
			void refetch();
		},
		[chatId, dataUpdatedAt, refetch],
	);

	useEffect(() => {
		if (status !== "ready") return;

		for (const [id, reveal] of byId) {
			if (reveal.value !== null || reveal.revoked) reportedIds.current.delete(id);
		}
	}, [byId, status]);

	const missingIds = useMemo(() => {
		const missing = new Set<string>();

		if (status !== "ready") return missing;

		for (const [id, reportedTime] of reportedAt) {
			if (!byId.has(id) && dataUpdatedAt > reportedTime) missing.add(id);
		}

		return missing;
	}, [byId, dataUpdatedAt, reportedAt, status]);

	const value = useMemo(
		() => ({ status, byId, missingIds, reportUnknownGrantId }),
		[status, byId, missingIds, reportUnknownGrantId],
	);

	return <ChatRevealsContext.Provider value={value}>{children}</ChatRevealsContext.Provider>;
}
