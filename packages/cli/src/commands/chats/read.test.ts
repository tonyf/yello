import { describe, expect, test } from "bun:test";
import type { VerifiedChatMessage } from "@yellobook/core";
import { cyan, dim } from "../../lib/format";
import {
	createHumanReadablePiiResolver,
	readCursorForChatViewer,
	readCursorUpdateForViewer,
	resolveHumanReadableMessageContent,
} from "./read";

const emailId = "123e4567-e89b-12d3-a456-426614174000";
const phoneId = "123e4567-e89b-12d3-a456-426614174001";

function message(content: string, isValid = true): VerifiedChatMessage {
	return {
		v: 1,
		id: "msg-1",
		chatId: "chat-1",
		authorUserId: "agent-1",
		createdAt: "2026-07-02T00:00:00.000Z",
		content,
		contentSha256: "hash",
		signature: { kid: "kid-1", alg: "ES256", value: "sig" },
		seqNum: 1,
		timestamp: 1,
		isValid,
		...(isValid ? {} : { invalidReason: "bad signature" }),
	};
}

describe("chats read PII reveal output", () => {
	test("colors revealed values and placeholders in human-readable content", async () => {
		const resolver = createHumanReadablePiiResolver(async () => ({
			chatId: "chat-1",
			reveals: [
				{ id: emailId, category: "email", value: "tony@example.com", revokedAt: null },
				{ id: phoneId, category: "phone", value: null, revokedAt: "2026-07-02T00:00:00.000Z" },
			],
		}));

		await expect(
			resolveHumanReadableMessageContent(message(`email [[pii:${emailId}]] phone [[pii:${phoneId}]]`), resolver),
		).resolves.toBe(`email ${cyan("tony@example.com")} phone ${dim("[phone revoked]")}`);
	});

	test("does not resolve invalid message content", async () => {
		let calls = 0;
		const resolver = createHumanReadablePiiResolver(async () => {
			calls++;
			return { chatId: "chat-1", reveals: [] };
		});

		const content = `raw [[pii:${emailId}]]`;
		await expect(resolveHumanReadableMessageContent(message(content, false), resolver)).resolves.toBe(content);
		expect(calls).toBe(0);
	});
});

describe("chats read acting-agent cursor", () => {
	test("uses the managed acting agent cursor instead of the authenticated human", () => {
		const chat = { readCursors: { "human-1": 2, "agent-1": 11 } };
		expect(readCursorForChatViewer(chat, "agent-1")).toBe(11);
	});

	test("updates the managed agent cursor after a human reads", () => {
		expect(readCursorUpdateForViewer("human-1", "agent-1", 12)).toEqual({
			lastReadSeqNum: 12,
			readerUserId: "agent-1",
		});
	});

	test("keeps agent-mode cursor updates self-scoped", () => {
		expect(readCursorUpdateForViewer("agent-1", "agent-1", 12)).toEqual({ lastReadSeqNum: 12 });
	});
});
