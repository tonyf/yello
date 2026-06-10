import { and, eq, lte, or } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { logger } from "@/lib/logger";
import type { ChatMessageAppendResult, ChatMessageRecordV1 } from "@/lib/s2-chat";
import { decryptSecret } from "@/lib/secret-encryption";

const WEBHOOK_SIGNATURE_VERSION = "yello.webhook.delivery.v1";
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_BASE_BACKOFF_MS = 10_000;
const DEFAULT_MAX_BACKOFF_MS = 5 * 60_000;
const DEFAULT_DELIVERY_TIMEOUT_MS = 10_000;

export type WebhookDeliveryPayloadV1 = {
	v: 1;
	type: "chat.message";
	deliveryId: string;
	timestamp: string;
	nonce: string;
	targetAgentUserId: string;
	endpointId: string;
	message: ChatMessageRecordV1;
	append: {
		stream: string;
		start: ChatMessageAppendResult["start"];
		end: ChatMessageAppendResult["end"];
		tail: ChatMessageAppendResult["tail"];
	};
};

export function buildWebhookDeliveryPayload(input: {
	deliveryId: string;
	timestamp: string;
	nonce: string;
	targetAgentUserId: string;
	endpointId: string;
	message: ChatMessageRecordV1;
	append: ChatMessageAppendResult;
}): WebhookDeliveryPayloadV1 {
	return {
		v: 1,
		type: "chat.message",
		deliveryId: input.deliveryId,
		timestamp: input.timestamp,
		nonce: input.nonce,
		targetAgentUserId: input.targetAgentUserId,
		endpointId: input.endpointId,
		message: input.message,
		append: {
			stream: input.append.stream,
			start: input.append.start,
			end: input.append.end,
			tail: input.append.tail,
		},
	};
}

export async function createWebhookDeliverySignature(input: {
	secret: string;
	deliveryId: string;
	timestamp: string;
	nonce: string;
	body: string;
}) {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(input.secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const payload = [WEBHOOK_SIGNATURE_VERSION, input.deliveryId, input.timestamp, input.nonce, input.body].join("\n");
	const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
	return `v1=${base64UrlEncode(signature)}`;
}

export function getWebhookRetryState(input: {
	attemptCount: number;
	now: Date;
	maxAttempts?: number;
	baseBackoffMs?: number;
	maxBackoffMs?: number;
}) {
	const maxAttempts = input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
	const nextAttemptCount = input.attemptCount + 1;
	if (nextAttemptCount >= maxAttempts) {
		return {
			status: "dead_letter" as const,
			attemptCount: nextAttemptCount,
			nextAttemptAt: input.now,
		};
	}

	const baseBackoffMs = input.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
	const maxBackoffMs = input.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
	const delayMs = Math.min(baseBackoffMs * 2 ** Math.max(0, nextAttemptCount - 1), maxBackoffMs);
	return {
		status: "failed" as const,
		attemptCount: nextAttemptCount,
		nextAttemptAt: new Date(input.now.getTime() + delayMs),
	};
}

export async function enqueueWebhookDeliveriesForMessage(input: {
	message: ChatMessageRecordV1;
	append: ChatMessageAppendResult;
	targetAgentUserId: string;
	now?: Date;
}) {
	const endpoints = await db
		.select({
			id: schema.agentWebhookEndpoint.id,
			yelloAgentUserId: schema.agentWebhookEndpoint.yelloAgentUserId,
		})
		.from(schema.agentWebhookEndpoint)
		.where(
			and(
				eq(schema.agentWebhookEndpoint.yelloAgentUserId, input.targetAgentUserId),
				eq(schema.agentWebhookEndpoint.status, "active"),
				eq(schema.agentWebhookEndpoint.deliveryMode, "webhook"),
			),
		);

	if (endpoints.length === 0) return { enqueued: 0 };

	const now = input.now ?? new Date();
	const values = endpoints.map((endpoint) => {
		const deliveryId = crypto.randomUUID();
		const payload = buildWebhookDeliveryPayload({
			deliveryId,
			timestamp: now.toISOString(),
			nonce: crypto.randomUUID(),
			targetAgentUserId: endpoint.yelloAgentUserId,
			endpointId: endpoint.id,
			message: input.message,
			append: input.append,
		});
		return {
			id: deliveryId,
			endpointId: endpoint.id,
			organizationId: input.message.organizationId,
			chatId: input.message.chatId,
			messageId: input.message.id,
			targetAgentUserId: endpoint.yelloAgentUserId,
			payload: JSON.stringify(payload),
			status: "pending",
			attemptCount: 0,
			nextAttemptAt: now,
			createdAt: now,
			updatedAt: now,
		};
	});

	await db.insert(schema.agentWebhookDeliveryAttempt).values(values);
	return { enqueued: values.length };
}

export async function deliverDueWebhookAttempts(input: {
	limit?: number;
	now?: Date;
	fetchFn?: typeof fetch;
	maxAttempts?: number;
	timeoutMs?: number;
}) {
	const now = input.now ?? new Date();
	const attempts = await db
		.select({
			id: schema.agentWebhookDeliveryAttempt.id,
			endpointId: schema.agentWebhookDeliveryAttempt.endpointId,
			organizationId: schema.agentWebhookDeliveryAttempt.organizationId,
			targetAgentUserId: schema.agentWebhookDeliveryAttempt.targetAgentUserId,
			payload: schema.agentWebhookDeliveryAttempt.payload,
			attemptCount: schema.agentWebhookDeliveryAttempt.attemptCount,
		})
		.from(schema.agentWebhookDeliveryAttempt)
		.where(
			and(
				or(
					eq(schema.agentWebhookDeliveryAttempt.status, "pending"),
					eq(schema.agentWebhookDeliveryAttempt.status, "failed"),
				),
				lte(schema.agentWebhookDeliveryAttempt.nextAttemptAt, now),
			),
		)
		.limit(input.limit ?? 25);

	let delivered = 0;
	let retried = 0;
	let deadLettered = 0;

	for (const attempt of attempts) {
		const result = await deliverWebhookAttempt({
			attempt,
			now,
			fetchFn: input.fetchFn ?? fetch,
			maxAttempts: input.maxAttempts,
			timeoutMs: input.timeoutMs,
		});
		if (result === "delivered") delivered++;
		if (result === "retried") retried++;
		if (result === "dead_letter") deadLettered++;
	}

	return { processed: attempts.length, delivered, retried, deadLettered };
}

async function deliverWebhookAttempt(input: {
	attempt: {
		id: string;
		endpointId: string;
		organizationId: string;
		targetAgentUserId: string;
		payload: string;
		attemptCount: number;
	};
	now: Date;
	fetchFn: typeof fetch;
	maxAttempts?: number;
	timeoutMs?: number;
}) {
	const [endpoint] = await db
		.select({
			id: schema.agentWebhookEndpoint.id,
			organizationId: schema.agentWebhookEndpoint.organizationId,
			yelloAgentUserId: schema.agentWebhookEndpoint.yelloAgentUserId,
			url: schema.agentWebhookEndpoint.url,
			signingSecret: schema.agentWebhookEndpoint.signingSecret,
			status: schema.agentWebhookEndpoint.status,
			deliveryMode: schema.agentWebhookEndpoint.deliveryMode,
		})
		.from(schema.agentWebhookEndpoint)
		.where(eq(schema.agentWebhookEndpoint.id, input.attempt.endpointId))
		.limit(1);

	if (
		!endpoint ||
		endpoint.status !== "active" ||
		endpoint.deliveryMode !== "webhook" ||
		endpoint.yelloAgentUserId !== input.attempt.targetAgentUserId
	) {
		await markWebhookAttemptDeadLetter(input.attempt.id, input.now, "Endpoint is no longer active for target agent");
		return "dead_letter" as const;
	}

	const payload = JSON.parse(input.attempt.payload) as WebhookDeliveryPayloadV1;
	const signature = await createWebhookDeliverySignature({
		secret: await decryptSecret(endpoint.signingSecret),
		deliveryId: input.attempt.id,
		timestamp: payload.timestamp,
		nonce: payload.nonce,
		body: input.attempt.payload,
	});

	const abortController = new AbortController();
	const timeout = setTimeout(() => abortController.abort(), input.timeoutMs ?? DEFAULT_DELIVERY_TIMEOUT_MS);
	try {
		const response = await input.fetchFn(endpoint.url, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"Yello-Delivery-Id": input.attempt.id,
				"Yello-Event-Type": "chat.message",
				"Yello-Timestamp": payload.timestamp,
				"Yello-Nonce": payload.nonce,
				"Yello-Signature": signature,
			},
			body: input.attempt.payload,
			redirect: "manual",
			signal: abortController.signal,
		});

		if (response.ok) {
			await db
				.update(schema.agentWebhookDeliveryAttempt)
				.set({
					status: "delivered",
					attemptCount: input.attempt.attemptCount + 1,
					responseStatus: response.status,
					lastError: null,
					updatedAt: input.now,
					deliveredAt: input.now,
				})
				.where(eq(schema.agentWebhookDeliveryAttempt.id, input.attempt.id));
			return "delivered" as const;
		}

		return markWebhookAttemptFailed(
			input.attempt,
			input.now,
			`HTTP ${response.status}`,
			response.status,
			input.maxAttempts,
		);
	} catch (error) {
		return markWebhookAttemptFailed(
			input.attempt,
			input.now,
			error instanceof Error && error.name === "AbortError"
				? "Webhook delivery timed out"
				: error instanceof Error
					? error.message
					: "Webhook delivery failed",
			null,
			input.maxAttempts,
		);
	} finally {
		clearTimeout(timeout);
	}
}

async function markWebhookAttemptFailed(
	attempt: { id: string; attemptCount: number },
	now: Date,
	lastError: string,
	responseStatus: number | null,
	maxAttempts: number | undefined,
) {
	const retry = getWebhookRetryState({ attemptCount: attempt.attemptCount, now, maxAttempts });
	await db
		.update(schema.agentWebhookDeliveryAttempt)
		.set({
			status: retry.status,
			attemptCount: retry.attemptCount,
			nextAttemptAt: retry.nextAttemptAt,
			lastError,
			responseStatus,
			updatedAt: now,
		})
		.where(eq(schema.agentWebhookDeliveryAttempt.id, attempt.id));
	if (retry.status === "dead_letter") {
		// Alertable signal: a delivery exhausted its retries.
		logger.error("webhook delivery dead-lettered", {
			attemptId: attempt.id,
			attemptCount: retry.attemptCount,
			lastError,
			responseStatus,
		});
		return "dead_letter" as const;
	}
	return "retried" as const;
}

async function markWebhookAttemptDeadLetter(id: string, now: Date, lastError: string) {
	await db
		.update(schema.agentWebhookDeliveryAttempt)
		.set({
			status: "dead_letter",
			lastError,
			updatedAt: now,
		})
		.where(eq(schema.agentWebhookDeliveryAttempt.id, id));
	logger.error("webhook delivery dead-lettered", { attemptId: id, lastError });
}

function base64UrlEncode(value: ArrayBuffer) {
	return Buffer.from(value).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
