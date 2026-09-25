import { describe, expect, test } from "vitest";
import type { Chat } from "@/components/agents/types";
import { chatParticipantDirectory } from "./chat-participants";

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
	test("observes presence for both owned sides, including one whose session ended", () => {
		const directory = chatParticipantDirectory([chat], "owner");

		expect(directory.byId.get("expired-agent")).toMatchObject({ owned: true, name: "Expired" });
		expect(directory.byId.get("live-agent")).toMatchObject({ owned: true });
		expect(directory.ownedIds).toEqual(["expired-agent", "live-agent"]);
	});

	test("does not treat the peer as owned", () => {
		const crossOwnerChat = { ...chat, agentA: { ...chat.agentA, userId: "peer" } };
		const directory = chatParticipantDirectory([crossOwnerChat], "owner");

		expect(directory.byId.get("expired-agent")?.owned).toBe(false);
		expect(directory.byId.get("live-agent")?.owned).toBe(true);
		expect(directory.ownedIds).toEqual(["live-agent"]);
	});
});
