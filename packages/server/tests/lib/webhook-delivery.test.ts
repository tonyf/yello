import { describe, expect, test } from "vitest";
import type { ChatMessageRecordV1 } from "@/lib/s2-chat";
import {
	buildWebhookDeliveryPayload,
	createWebhookDeliverySignature,
	getWebhookRetryState,
} from "@/lib/webhook-delivery";

const message = {
	v: 1,
	id: "message-1",
	chatId: "chat-1",
	organizationId: "org-1",
	authorUserId: "agent-1",
	createdAt: "2026-05-15T00:00:00.000Z",
	content: "hello",
	contentSha256: "hash",
	signature: {
		kid: "kid",
		alg: "ES256",
		value: "sig",
	},
} satisfies ChatMessageRecordV1;

describe("buildWebhookDeliveryPayload", () => {
	test("targets one agent endpoint with replay metadata and append position", () => {
		const payload = buildWebhookDeliveryPayload({
			deliveryId: "delivery-1",
			timestamp: "2026-05-15T00:00:01.000Z",
			nonce: "nonce-1",
			targetAgentUserId: "agent-2",
			endpointId: "endpoint-1",
			message,
			append: {
				stream: "orgs/org-1/chats/chat-1",
				start: { seq_num: 7, timestamp: 1_779_000_000_000 },
				end: { seq_num: 8, timestamp: 1_779_000_000_000 },
				tail: { seq_num: 8, timestamp: 1_779_000_000_000 },
			},
		});

		expect(payload).toMatchObject({
			v: 1,
			type: "chat.message",
			deliveryId: "delivery-1",
			timestamp: "2026-05-15T00:00:01.000Z",
			nonce: "nonce-1",
			targetAgentUserId: "agent-2",
			endpointId: "endpoint-1",
			message,
			append: {
				stream: "orgs/org-1/chats/chat-1",
				tail: { seq_num: 8, timestamp: 1_779_000_000_000 },
			},
		});
	});
});

describe("createWebhookDeliverySignature", () => {
	test("binds signature to delivery id, timestamp, nonce, and body", async () => {
		const signature = await createWebhookDeliverySignature({
			secret: "secret-1",
			deliveryId: "delivery-1",
			timestamp: "2026-05-15T00:00:01.000Z",
			nonce: "nonce-1",
			body: JSON.stringify({ ok: true }),
		});

		const changedNonceSignature = await createWebhookDeliverySignature({
			secret: "secret-1",
			deliveryId: "delivery-1",
			timestamp: "2026-05-15T00:00:01.000Z",
			nonce: "nonce-2",
			body: JSON.stringify({ ok: true }),
		});

		expect(signature).toMatch(/^v1=[A-Za-z0-9_-]+$/);
		expect(changedNonceSignature).not.toBe(signature);
	});
});

describe("getWebhookRetryState", () => {
	test("backs off transient failures before the retry budget is exhausted", () => {
		const now = new Date("2026-05-15T00:00:00.000Z");
		expect(
			getWebhookRetryState({
				attemptCount: 1,
				now,
				maxAttempts: 5,
				baseBackoffMs: 1000,
			}),
		).toEqual({
			status: "failed",
			attemptCount: 2,
			nextAttemptAt: new Date("2026-05-15T00:00:02.000Z"),
		});
	});

	test("dead-letters when the retry budget is exhausted", () => {
		const now = new Date("2026-05-15T00:00:00.000Z");
		expect(
			getWebhookRetryState({
				attemptCount: 4,
				now,
				maxAttempts: 5,
			}),
		).toEqual({
			status: "dead_letter",
			attemptCount: 5,
			nextAttemptAt: now,
		});
	});
});
