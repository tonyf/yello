import { db } from "@server/db";
import * as schema from "@server/db/schema";
import type { ChatMessageAppendResult, ChatMessageRecordV1 } from "@server/lib/chat/s2-chat";
import { logger } from "@server/lib/platform/logger";
import { decryptSecret } from "@server/lib/platform/secret-encryption";
import {
	sendPinnedWebhookRequest,
	type WebhookRequest,
	type WebhookResolver,
} from "@server/lib/webhooks/webhook-destination";
import { and, asc, eq, inArray, isNull, lte, or } from "drizzle-orm";

const WEBHOOK_SIGNATURE_VERSION = "yello.webhook.delivery.v1";
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_BASE_BACKOFF_MS = 10_000;
const DEFAULT_MAX_BACKOFF_MS = 5 * 60_000;
const DEFAULT_DELIVERY_TIMEOUT_MS = 10_000;
const DEFAULT_CLAIM_LEASE_MS = 60_000;
const DEFAULT_DELIVERY_CONCURRENCY = 4;

type ClaimedWebhookAttempt = {
	id: string;
	endpointId: string;
	targetAgentUserId: string;
	payload: string;
	attemptCount: number;
	claimToken: string;
	endpointUrl: string;
	endpointSigningSecret: string;
	endpointStatus: string;
	endpointDeliveryMode: string;
	endpointAgentUserId: string;
};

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

	await db
		.insert(schema.agentWebhookDeliveryAttempt)
		.values(values)
		.onConflictDoNothing({
			target: [
				schema.agentWebhookDeliveryAttempt.endpointId,
				schema.agentWebhookDeliveryAttempt.chatId,
				schema.agentWebhookDeliveryAttempt.messageId,
			],
		});
	const durableAttempts = await db
		.select({ id: schema.agentWebhookDeliveryAttempt.id })
		.from(schema.agentWebhookDeliveryAttempt)
		.where(
			and(
				eq(schema.agentWebhookDeliveryAttempt.chatId, input.message.chatId),
				eq(schema.agentWebhookDeliveryAttempt.messageId, input.message.id),
				eq(schema.agentWebhookDeliveryAttempt.targetAgentUserId, input.targetAgentUserId),
			),
		);
	return { enqueued: durableAttempts.length };
}

export async function deliverDueWebhookAttempts(input: {
	limit?: number;
	now?: Date;
	fetchFn?: typeof fetch;
	resolveWebhook?: WebhookResolver;
	requestWebhook?: WebhookRequest;
	maxAttempts?: number;
	timeoutMs?: number;
	leaseMs?: number;
	concurrency?: number;
}) {
	const now = input.now ?? new Date();
	const attempts = await claimDueWebhookAttempts({ limit: input.limit, now, leaseMs: input.leaseMs });

	const results = await mapWithConcurrency(attempts, input.concurrency ?? DEFAULT_DELIVERY_CONCURRENCY, (attempt) =>
		deliverWebhookAttempt({
			attempt,
			now,
			fetchFn: input.fetchFn,
			resolveWebhook: input.resolveWebhook,
			requestWebhook: input.requestWebhook,
			maxAttempts: input.maxAttempts,
			timeoutMs: input.timeoutMs,
		}),
	);

	return {
		processed: attempts.length,
		delivered: results.filter((result) => result === "delivered").length,
		retried: results.filter((result) => result === "retried").length,
		deadLettered: results.filter((result) => result === "dead_letter").length,
	};
}

export async function claimDueWebhookAttempts(input: { limit?: number; now?: Date; leaseMs?: number } = {}) {
	const now = input.now ?? new Date();
	const claimToken = crypto.randomUUID();
	const claimExpiresAt = new Date(now.getTime() + (input.leaseMs ?? DEFAULT_CLAIM_LEASE_MS));

	return db.transaction(async (tx) => {
		const candidates = await tx
			.select({
				id: schema.agentWebhookDeliveryAttempt.id,
				endpointId: schema.agentWebhookDeliveryAttempt.endpointId,
				targetAgentUserId: schema.agentWebhookDeliveryAttempt.targetAgentUserId,
				payload: schema.agentWebhookDeliveryAttempt.payload,
				attemptCount: schema.agentWebhookDeliveryAttempt.attemptCount,
				endpointUrl: schema.agentWebhookEndpoint.url,
				endpointSigningSecret: schema.agentWebhookEndpoint.signingSecret,
				endpointStatus: schema.agentWebhookEndpoint.status,
				endpointDeliveryMode: schema.agentWebhookEndpoint.deliveryMode,
				endpointAgentUserId: schema.agentWebhookEndpoint.yelloAgentUserId,
			})
			.from(schema.agentWebhookDeliveryAttempt)
			.innerJoin(
				schema.agentWebhookEndpoint,
				eq(schema.agentWebhookEndpoint.id, schema.agentWebhookDeliveryAttempt.endpointId),
			)
			.where(
				and(
					or(
						eq(schema.agentWebhookDeliveryAttempt.status, "pending"),
						eq(schema.agentWebhookDeliveryAttempt.status, "failed"),
					),
					lte(schema.agentWebhookDeliveryAttempt.nextAttemptAt, now),
					or(
						isNull(schema.agentWebhookDeliveryAttempt.claimToken),
						lte(schema.agentWebhookDeliveryAttempt.claimExpiresAt, now),
					),
				),
			)
			.orderBy(
				asc(schema.agentWebhookDeliveryAttempt.nextAttemptAt),
				asc(schema.agentWebhookDeliveryAttempt.createdAt),
			)
			.limit(input.limit ?? 25)
			.for("update", { of: schema.agentWebhookDeliveryAttempt, skipLocked: true });

		if (candidates.length === 0) return [];
		const ids = candidates.map((candidate) => candidate.id);
		await tx
			.update(schema.agentWebhookDeliveryAttempt)
			.set({ claimToken, claimExpiresAt, updatedAt: now })
			.where(inArray(schema.agentWebhookDeliveryAttempt.id, ids));
		return candidates.map((candidate) => ({ ...candidate, claimToken })) satisfies ClaimedWebhookAttempt[];
	});
}

async function deliverWebhookAttempt(input: {
	attempt: ClaimedWebhookAttempt;
	now: Date;
	fetchFn?: typeof fetch;
	resolveWebhook?: WebhookResolver;
	requestWebhook?: WebhookRequest;
	maxAttempts?: number;
	timeoutMs?: number;
}) {
	// Claims may wait behind the concurrency gate. Re-read mutable endpoint state at the last
	// possible moment so a disable, mode change, ownership change, URL rotation, or secret
	// rotation that happens after the batch claim takes effect before any network I/O.
	const [endpoint] = await db
		.select({
			url: schema.agentWebhookEndpoint.url,
			signingSecret: schema.agentWebhookEndpoint.signingSecret,
			status: schema.agentWebhookEndpoint.status,
			deliveryMode: schema.agentWebhookEndpoint.deliveryMode,
			yelloAgentUserId: schema.agentWebhookEndpoint.yelloAgentUserId,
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
		return markWebhookAttemptDeadLetter(input.attempt, input.now, "Endpoint is no longer active for target agent");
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
		const requestInit = {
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
		} satisfies RequestInit;
		// Existing tests inject fetchFn; production always uses the destination-pinned transport.
		const response = input.fetchFn
			? await input.fetchFn(endpoint.url, requestInit)
			: await sendPinnedWebhookRequest({
					url: endpoint.url,
					headers: requestInit.headers,
					body: input.attempt.payload,
					signal: abortController.signal,
					resolve: input.resolveWebhook,
					request: input.requestWebhook,
				});

		if (response.ok) {
			const [completed] = await db
				.update(schema.agentWebhookDeliveryAttempt)
				.set({
					status: "delivered",
					claimToken: null,
					claimExpiresAt: null,
					attemptCount: input.attempt.attemptCount + 1,
					responseStatus: response.status,
					lastError: null,
					updatedAt: input.now,
					deliveredAt: input.now,
				})
				.where(ownsWebhookAttemptClaim(input.attempt))
				.returning({ id: schema.agentWebhookDeliveryAttempt.id });
			return completed ? ("delivered" as const) : ("superseded" as const);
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
	attempt: Pick<ClaimedWebhookAttempt, "id" | "attemptCount" | "claimToken">,
	now: Date,
	lastError: string,
	responseStatus: number | null,
	maxAttempts: number | undefined,
) {
	const retry = getWebhookRetryState({ attemptCount: attempt.attemptCount, now, maxAttempts });
	const [completed] = await db
		.update(schema.agentWebhookDeliveryAttempt)
		.set({
			status: retry.status,
			claimToken: null,
			claimExpiresAt: null,
			attemptCount: retry.attemptCount,
			nextAttemptAt: retry.nextAttemptAt,
			lastError,
			responseStatus,
			updatedAt: now,
		})
		.where(ownsWebhookAttemptClaim(attempt))
		.returning({ id: schema.agentWebhookDeliveryAttempt.id });
	if (!completed) return "superseded" as const;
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

async function markWebhookAttemptDeadLetter(
	attempt: Pick<ClaimedWebhookAttempt, "id" | "claimToken">,
	now: Date,
	lastError: string,
) {
	const [completed] = await db
		.update(schema.agentWebhookDeliveryAttempt)
		.set({
			status: "dead_letter",
			claimToken: null,
			claimExpiresAt: null,
			lastError,
			updatedAt: now,
		})
		.where(ownsWebhookAttemptClaim(attempt))
		.returning({ id: schema.agentWebhookDeliveryAttempt.id });
	if (!completed) return "superseded" as const;
	logger.error("webhook delivery dead-lettered", { attemptId: attempt.id, lastError });
	return "dead_letter" as const;
}

function ownsWebhookAttemptClaim(attempt: { id: string; claimToken: string }) {
	return and(
		eq(schema.agentWebhookDeliveryAttempt.id, attempt.id),
		eq(schema.agentWebhookDeliveryAttempt.claimToken, attempt.claimToken),
	);
}

async function mapWithConcurrency<T, R>(items: T[], concurrency: number, task: (item: T) => Promise<R>) {
	const results = new Array<R>(items.length);
	let nextIndex = 0;
	const workerCount = Math.min(Math.max(1, Math.floor(concurrency)), items.length);
	await Promise.all(
		Array.from({ length: workerCount }, async () => {
			while (nextIndex < items.length) {
				const index = nextIndex++;
				results[index] = await task(items[index] as T);
			}
		}),
	);
	return results;
}

function base64UrlEncode(value: ArrayBuffer) {
	return Buffer.from(value).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
