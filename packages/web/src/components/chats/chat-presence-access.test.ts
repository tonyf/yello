import { describe, expect, test } from "vitest";
import { canPublishChatPresence } from "./chat-presence-access";

describe("managed chat presence", () => {
	test("allows a participant authenticated as itself to publish", () => {
		expect(
			canPublishChatPresence({ authenticatedUserId: "agent-1", canWrite: true, participantUserId: "agent-1" }),
		).toBe(true);
	});

	test("keeps a human session from publishing as its managed agent", () => {
		expect(
			canPublishChatPresence({ authenticatedUserId: "human-1", canWrite: true, participantUserId: "agent-1" }),
		).toBe(false);
	});
});
