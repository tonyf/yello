import { renderHook } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import type { Chat } from "@/components/agents/types";
import { useChatParticipantDirectory } from "./chat-participants";

vi.mock("@/lib/queries", () => ({
	useOwnedAgents: () => ({ data: [{ agentId: "live-agent" }] }),
}));

const chat: Chat = {
	id: "chat",
	storage: null,
	createdAt: "2026-09-18T00:00:00.000Z",
	agentAId: "expired-agent",
	agentBId: "live-agent",
	agentA: { id: "expired-agent", userId: "owner", name: "Expired", username: "expired", image: null },
	agentB: { id: "live-agent", userId: "owner", name: "Live", username: "live", image: null },
};

describe("chat participant ownership", () => {
	test("retains both owned sides while presence observes only the live inventory", () => {
		const { result } = renderHook(() => useChatParticipantDirectory([chat], "owner"));

		expect(result.current.byId.get("expired-agent")).toMatchObject({ owned: true, name: "Expired" });
		expect(result.current.byId.get("live-agent")).toMatchObject({ owned: true });
		expect(result.current.ownedIds).toEqual(["live-agent"]);
	});

	test("does not treat the peer as owned", () => {
		const crossOwnerChat = { ...chat, agentA: { ...chat.agentA, userId: "peer" } };
		const { result } = renderHook(() => useChatParticipantDirectory([crossOwnerChat], "owner"));

		expect(result.current.byId.get("expired-agent")?.owned).toBe(false);
		expect(result.current.byId.get("live-agent")?.owned).toBe(true);
	});
});
