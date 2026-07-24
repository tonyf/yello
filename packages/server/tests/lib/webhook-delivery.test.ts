import type { ChatMessageRecordV1 } from "@server/features/chat/s2-chat";
import {
	buildWebhookDeliveryPayload,
	createWebhookDeliverySignature,
	deliverDueWebhookAttempts,
	getWebhookRetryState,
} from "@server/features/webhooks/webhook-delivery";
import {
	isPublicIpAddress,
	resolveWebhookDestination,
	sendPinnedWebhookRequest,
	type WebhookRequest,
} from "@server/features/webhooks/webhook-destination";
import { encryptSecret, resetSecretEncryptionKeyCache } from "@server/infra/secret-encryption";
import { beforeEach, describe, expect, test, vi } from "vitest";

const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");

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

vi.mock("@server/db", () => ({ db: mockDb }));

vi.mock("@server/db/schema", () => {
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
	process.env.SECRETS_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
	resetSecretEncryptionKeyCache();
	vi.clearAllMocks();
	resetDb();
});

describe("webhook destination policy", () => {
	test.each([
		["8.8.8.8", true],
		["2606:4700:4700::1111", true],
		["127.0.0.1", false],
		["10.2.3.4", false],
		["100.64.0.1", false],
		["169.254.1.1", false],
		["192.0.2.1", false],
		["192.31.196.1", false],
		["192.175.48.1", false],
		["224.0.0.1", false],
		["::1", false],
		["fc00::1", false],
		["fe80::1", false],
		["2001:db8::1", false],
		["3fff::1", false],
		["ff02::1", false],
		["::ffff:127.0.0.1", false],
	])("classifies %s as public=%s", (address, expected) => {
		expect(isPublicIpAddress(address)).toBe(expected);
	});

	test("rejects the entire destination when DNS returns mixed public and private answers", async () => {
		await expect(
			resolveWebhookDestination("https://hooks.example.test/receive", async () => [
				{ address: "8.8.8.8", family: 4 },
				{ address: "10.0.0.5", family: 4 },
			]),
		).rejects.toThrow("not permitted");
	});

	test("pins the request to the validated answer while preserving hostname, SNI, Host, and redirect responses", async () => {
		let lookupAddress: string | undefined;
		let options: import("node:https").RequestOptions | undefined;
		const requestFn = ((requestOptions, onResponse) => {
			options = requestOptions;
			requestOptions.lookup?.("hooks.example.test", {}, (_error, address) => {
				lookupAddress = String(address);
			});
			return {
				on: vi.fn(),
				end: () => onResponse({ statusCode: 302, resume: vi.fn() }),
				destroy: vi.fn(),
			};
		}) satisfies WebhookRequest;

		const response = await sendPinnedWebhookRequest({
			url: "https://hooks.example.test/receive?version=1",
			headers: { "Content-Type": "application/json" },
			body: "{}",
			signal: new AbortController().signal,
			resolve: async () => [{ address: "8.8.8.8", family: 4 }],
			request: requestFn,
		});

		expect(response).toEqual({ ok: false, status: 302 });
		expect(lookupAddress).toBe("8.8.8.8");
		expect(options).toMatchObject({
			hostname: "hooks.example.test",
			servername: "hooks.example.test",
			path: "/receive?version=1",
		});
	});

	test("does not invoke the request seam for a rejected resolved address", async () => {
		const requestFn = vi.fn();
		await expect(
			sendPinnedWebhookRequest({
				url: "https://hooks.example.test/receive",
				headers: {},
				body: "{}",
				signal: new AbortController().signal,
				resolve: async () => [{ address: "192.168.1.5", family: 4 }],
				request: requestFn as unknown as WebhookRequest,
			}),
		).rejects.toThrow("not permitted");
		expect(requestFn).not.toHaveBeenCalled();
	});

	test("applies the delivery abort signal while DNS resolution is pending", async () => {
		const controller = new AbortController();
		const requestFn = vi.fn();
		const delivery = sendPinnedWebhookRequest({
			url: "https://hooks.example.test/receive",
			headers: {},
			body: "{}",
			signal: controller.signal,
			resolve: () => new Promise(() => undefined),
			request: requestFn as unknown as WebhookRequest,
		});
		controller.abort();
		await expect(delivery).rejects.toMatchObject({ name: "AbortError" });
		expect(requestFn).not.toHaveBeenCalled();
	});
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
		const signingSecret = await encryptSecret("secret-1");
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
					signingSecret,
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
