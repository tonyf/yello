import { describe, expect, test } from "bun:test";
import type { ChatPermissionsSource } from "@yellobook/core";
import { guardTuiMessage, invalidateChatPiiModes } from "./privacy-filter";

describe("TUI outbound privacy guard", () => {
	test("requests policy modes for the selected managed sender", async () => {
		let requestedSenderUserId: string | undefined;
		const api: ChatPermissionsSource = {
			getChatPermissions: async (_chatId, options) => {
				requestedSenderUserId = options?.senderUserId;
				return { modes: { email: "redact" } };
			},
		};
		const chatId = "managed-sender-policy-chat";
		invalidateChatPiiModes(chatId);

		const guarded = await guardTuiMessage(api, chatId, "managed-agent-1", "Reach me at agent@example.com");

		expect(requestedSenderUserId).toBe("managed-agent-1");
		expect(guarded.text).toBe("Reach me at [redacted email]");
		expect(guarded.filterActive).toBe(true);
	});
});
