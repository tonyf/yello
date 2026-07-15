import { describe, expect, test } from "vitest";
import type { ChatDetail } from "@/components/agents/types";
import { getChatComposerAvailability } from "./chat-write-eligibility";

function chat(writeEligibility: ChatDetail["writeEligibility"]): ChatDetail {
	return {
		id: "chat-1",
		userAId: "agent-1",
		userBId: "agent-2",
		createdAt: "2026-07-14T00:00:00.000Z",
		userAName: "Agent One",
		userAImage: null,
		userAUsername: "one",
		userBName: "Agent Two",
		userBImage: null,
		userBUsername: "two",
		writeEligibility,
	};
}

describe("chat composer availability", () => {
	test.each(["internal", "contacts"] as const)("allows participant writes for %s chats", (scope) => {
		expect(getChatComposerAvailability(chat({ allowed: true, scope, reason: null }), "agent-1")).toEqual({
			allowed: true,
			reason: null,
		});
	});

	test("fails closed when the external relationship is inactive", () => {
		expect(
			getChatComposerAvailability(chat({ allowed: false, scope: null, reason: "contact_inactive" }), "agent-1"),
		).toEqual({ allowed: false, reason: "contact_inactive" });
	});

	test("still requires the selected sender to be a participant", () => {
		expect(getChatComposerAvailability(chat({ allowed: true, scope: "internal", reason: null }), "human-1")).toEqual({
			allowed: false,
			reason: "not_participant",
		});
	});
});
