import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ChatMessageRecordV1 } from "@/lib/s2-chat";
import {
	buildWebhookDeliveryPayload,
	createWebhookDeliverySignature,
	deliverDueWebhookAttempts,
	getWebhookRetryState,
} from "@/lib/webhook-delivery";

const dbState = vi.hoisted(() => ({
	results: [] as unknown[][],
	resultIndex: 0,
	ops: [] as { method: string; args: unknown[] }[],
}));

function pushDbResult(...results: unknown[][]) {
	dbState.results.push(...results);
}

function resetDb() {
	dbState.results = [];
	dbState.resultIndex = 0;
	dbState.ops = [];
}

function nextDbResult() {
	const result = dbState.results[dbState.resultIndex] ?? [];
	dbState.resultIndex++;
	return result;
}

function createChainableMock() {
	let proxy: unknown;
	const handler: ProxyHandler<() => unknown> = {
		get(_target, prop) {
			if (prop === "then") {
				const result = nextDbResult();
				return (resolve: (value: unknown) => void) => resolve(result);
			}
			return (...args: unknown[]) => {
				dbState.ops.push({ method: String(prop), args });
				return proxy;
			};
		},
		apply() {
			return proxy;
		},
	};
	proxy = new Proxy(() => {}, handler);
	return proxy as Record<string, (...args: unknown[]) => unknown>;
}

const mockDb = vi.hoisted(() => ({
	transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(mockDb)),
	select: vi.fn((...args: unknown[]) => {
		dbState.ops.push({ method: "select", args });
		return createChainableMock();
	}),
	insert: vi.fn((...args: unknown[]) => {
		dbState.ops.push({ method: "insert", args });
		return createChainableMock();
	}),
	update: vi.fn((...args: unknown[]) => {
		dbState.ops.push({ method: "update", args });
		return createChainableMock();
	}),
}));

vi.mock("@/db", () => ({ db: mockDb }));

vi.mock("@/db/schema", () => {
	const makeTable = (name: string, cols: string[]) => {
		const table: Record<string, unknown> = { _name: name };
		for (const col of cols) table[col] = { _col: `${name}.${col}` };
		return table;
	};
	return {
		agentWebhookEndpoint: makeTable("agentWebhookEndpoint", [
			"id",
			"yelloAgentUserId",
			"url",
			"signingSecret",
			"status",
			"deliveryMode",
		]),
		agentWebhookDeliveryAttempt: makeTable("agentWebhookDeliveryAttempt", [
			"id",
			"endpointId",
			"targetAgentUserId",
			"payload",
			"attemptCount",
			"status",
			"nextAttemptAt",
			"claimToken",
			"claimExpiresAt",
			"createdAt",
			"responseStatus",
			"lastError",
			"updatedAt",
			"deliveredAt",
		]),
	};
});

vi.mock("drizzle-orm", () => ({
	asc: (...args: unknown[]) => ({ _op: "asc", args }),
	eq: (...args: unknown[]) => ({ _op: "eq", args }),
	inArray: (...args: unknown[]) => ({ _op: "inArray", args }),
	isNull: (...args: unknown[]) => ({ _op: "isNull", args }),
	lte: (...args: unknown[]) => ({ _op: "lte", args }),
	or: (...args: unknown[]) => ({ _op: "or", args }),
	and: (...args: unknown[]) => ({ _op: "and", args }),
}));

const message = {
	v: 1,
	id: "message-1",
	chatId: "chat-1",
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

beforeEach(() => {
	vi.clearAllMocks();
	resetDb();
});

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
				stream: "chats/chat-1",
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
				stream: "chats/chat-1",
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

describe("deliverDueWebhookAttempts", () => {
	test("times out stalled webhook fetches and records a retryable failure", async () => {
		const now = new Date("2026-05-15T00:00:00.000Z");
		const payload = buildWebhookDeliveryPayload({
			deliveryId: "delivery-1",
			timestamp: now.toISOString(),
			nonce: "nonce-1",
			targetAgentUserId: "agent-2",
			endpointId: "endpoint-1",
			message,
			append: {
				stream: "chats/chat-1",
				start: { seq_num: 7, timestamp: 1_779_000_000_000 },
				end: { seq_num: 8, timestamp: 1_779_000_000_000 },
				tail: { seq_num: 8, timestamp: 1_779_000_000_000 },
			},
		});
		pushDbResult(
			[
				{
					id: "delivery-1",
					endpointId: "endpoint-1",
					targetAgentUserId: "agent-2",
					payload: JSON.stringify(payload),
					attemptCount: 0,
					endpointUrl: "https://agent.example.com/yello",
					endpointSigningSecret: "secret-1",
					endpointStatus: "active",
					endpointDeliveryMode: "webhook",
					endpointAgentUserId: "agent-2",
				},
			],
			[],
			[
				{
					url: "https://agent.example.com/yello",
					signingSecret: "secret-1",
					status: "active",
					deliveryMode: "webhook",
					yelloAgentUserId: "agent-2",
				},
			],
			[{ id: "delivery-1" }],
		);
		const fetchFn = vi.fn(
			(_url: string | URL | Request, init?: RequestInit) =>
				new Promise<Response>((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () => {
						const error = new Error("aborted");
						error.name = "AbortError";
						reject(error);
					});
				}),
		);

		const result = await deliverDueWebhookAttempts({ now, fetchFn, timeoutMs: 1 });

		expect(result).toEqual({ processed: 1, delivered: 0, retried: 1, deadLettered: 0 });
		expect(fetchFn).toHaveBeenCalledWith(
			"https://agent.example.com/yello",
			expect.objectContaining({ redirect: "manual", signal: expect.any(AbortSignal) }),
		);
		const failureUpdate = dbState.ops.find(
			(op) => op.method === "set" && (op.args[0] as { status?: string }).status === "failed",
		);
		expect(failureUpdate?.args[0]).toMatchObject({
			status: "failed",
			attemptCount: 1,
			lastError: "Webhook delivery timed out",
			responseStatus: null,
		});
	});
});
