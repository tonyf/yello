import * as schema from "@server/db/schema";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeAgent, makeHuman, makeOrg } from "../helpers/test-db";

// Real PGlite database; outbound HTTP via an injected fetchFn. Auth mocked only for the retry route.
const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});

const currentUser: { id: string; role?: string | null } = { id: "unset" };

vi.mock("@server/db", async () => ({ db: (await testDbPromise).db }));
vi.mock("dotenv/config", () => ({}));
vi.mock("@server/features/auth/auth", () => ({
	agentSessionHasCapability: vi.fn(() => true),
	requireAgentCapability: vi.fn(() => null),
	requireAuth: vi.fn(async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", currentUser);
		c.set("session", { id: "session-1" });
		c.set("agentSession", null);
		await next();
	}),
}));

const TEST_KEY = Buffer.from(new Uint8Array(32).fill(9)).toString("base64url");

type ReceivedDelivery = { url: string; headers: Record<string, string>; body: string };

function makeReceiver(responses: number[]) {
	const received: ReceivedDelivery[] = [];
	let call = 0;
	const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
		const headers: Record<string, string> = {};
		new Headers(init?.headers).forEach((value, key) => {
			headers[key] = value;
		});
		received.push({ url: String(input), headers, body: String(init?.body ?? "") });
		const status = responses[Math.min(call, responses.length - 1)] ?? 200;
		call += 1;
		return new Response(status >= 400 ? "err" : "ok", { status });
	}) as typeof fetch;
	return { fetchFn, received };
}

async function hmacSignature(secret: string, deliveryId: string, timestamp: string, nonce: string, body: string) {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const payload = ["yello.webhook.delivery.v1", deliveryId, timestamp, nonce, body].join("\n");
	const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
	return `v1=${Buffer.from(signature).toString("base64url")}`;
}

describe("webhook delivery worker (integration)", () => {
	let db: Awaited<typeof testDbPromise>["db"];

	beforeEach(async () => {
		db = (await testDbPromise).db;
		process.env.SECRETS_ENCRYPTION_KEY = TEST_KEY;
		const { resetSecretEncryptionKeyCache } = await import("@server/infra/secret-encryption");
		resetSecretEncryptionKeyCache();
	});

	afterEach(async () => {
		delete process.env.SECRETS_ENCRYPTION_KEY;
		const { resetSecretEncryptionKeyCache } = await import("@server/infra/secret-encryption");
		resetSecretEncryptionKeyCache();
	});

	async function seedEndpointWithMessage() {
		const { encryptSecret } = await import("@server/infra/secret-encryption");
		const { enqueueWebhookDeliveriesForMessage } = await import("@server/features/webhooks/webhook-delivery");

		const org = await makeOrg(db);
		const sender = await makeAgent(db, org.id);
		const recipient = await makeAgent(db, org.id);
		const [chat] = await db
			.insert(schema.chat)
			.values({
				id: crypto.randomUUID(),
				userAId: sender.user.id,
				userBId: recipient.user.id,
			})
			.returning();
		if (!chat) throw new Error("chat fixture failed");

		const plaintextSecret = "shh-webhook-secret";
		const [endpoint] = await db
			.insert(schema.agentWebhookEndpoint)
			.values({
				id: crypto.randomUUID(),
				yelloAgentUserId: recipient.user.id,
				url: "https://receiver.example.test/hook",
				signingSecret: await encryptSecret(plaintextSecret),
			})
			.returning();
		if (!endpoint) throw new Error("endpoint fixture failed");

		const message = {
			v: 1 as const,
			id: crypto.randomUUID(),
			chatId: chat.id,
			authorUserId: sender.user.id,
			createdAt: new Date().toISOString(),
			content: "hello",
			contentSha256: "fake-sha",
			signature: { kid: "k", alg: "ES256" as const, value: "sig" },
		};
		const append = {
			stream: `chats/${chat.id}`,
			start: { seq_num: 0, timestamp: Date.now() },
			end: { seq_num: 1, timestamp: Date.now() },
			tail: { seq_num: 1, timestamp: Date.now() },
		};

		const enqueue = await enqueueWebhookDeliveriesForMessage({
			message,
			append,
			targetAgentUserId: recipient.user.id,
		});
		expect(enqueue.enqueued).toBe(1);

		const [attempt] = await db
			.select()
			.from(schema.agentWebhookDeliveryAttempt)
			.where(eq(schema.agentWebhookDeliveryAttempt.endpointId, endpoint.id));
		if (!attempt) throw new Error("attempt row missing");

		return { org, endpoint, attempt, plaintextSecret };
	}

	it("delivers with a verifiable HMAC signature over the exact stored payload", async () => {
		const { deliverDueWebhookAttempts } = await import("@server/features/webhooks/webhook-delivery");
		const { endpoint, attempt, plaintextSecret } = await seedEndpointWithMessage();

		const receiver = makeReceiver([200]);
		const result = await deliverDueWebhookAttempts({ fetchFn: receiver.fetchFn });
		expect(result).toMatchObject({ delivered: 1, retried: 0, deadLettered: 0 });

		const [delivery] = receiver.received;
		expect(delivery?.url).toBe(endpoint.url);
		expect(delivery?.headers["yello-delivery-id"]).toBe(attempt.id);
		expect(delivery?.headers["yello-event-type"]).toBe("chat.message");

		// Recompute the HMAC with the PLAINTEXT secret — proves the worker decrypted the stored value.
		const expected = await hmacSignature(
			plaintextSecret,
			attempt.id,
			delivery?.headers["yello-timestamp"] ?? "",
			delivery?.headers["yello-nonce"] ?? "",
			delivery?.body ?? "",
		);
		expect(delivery?.headers["yello-signature"]).toBe(expected);

		const [row] = await db
			.select()
			.from(schema.agentWebhookDeliveryAttempt)
			.where(eq(schema.agentWebhookDeliveryAttempt.id, attempt.id));
		expect(row?.status).toBe("delivered");
		expect(row?.deliveredAt).toBeInstanceOf(Date);
		expect(row?.responseStatus).toBe(200);
	});

	// YELLO-75: one agent has ONE webhook endpoint; deliveries from different chats must be
	// distinguishable by the receiver (Hermes-style per-chat routing off the payload alone).
	it("disambiguates two chats through a single endpoint with verifiable signatures", async () => {
		const { encryptSecret } = await import("@server/infra/secret-encryption");
		const { deliverDueWebhookAttempts, enqueueWebhookDeliveriesForMessage } = await import(
			"@server/features/webhooks/webhook-delivery"
		);

		const org = await makeOrg(db);
		const senderOne = await makeAgent(db, org.id);
		const senderTwo = await makeAgent(db, org.id);
		const recipient = await makeAgent(db, org.id);

		const chats = await db
			.insert(schema.chat)
			.values([
				{ id: crypto.randomUUID(), userAId: senderOne.user.id, userBId: recipient.user.id },
				{ id: crypto.randomUUID(), userAId: senderTwo.user.id, userBId: recipient.user.id },
			])
			.returning();
		const [chatOne, chatTwo] = chats;
		if (!chatOne || !chatTwo) throw new Error("chat fixtures failed");

		const plaintextSecret = "one-endpoint-two-chats";
		const [endpoint] = await db
			.insert(schema.agentWebhookEndpoint)
			.values({
				id: crypto.randomUUID(),
				yelloAgentUserId: recipient.user.id,
				url: "https://receiver.example.test/hook",
				signingSecret: await encryptSecret(plaintextSecret),
			})
			.returning();
		if (!endpoint) throw new Error("endpoint fixture failed");

		const makeMessage = (chatId: string, authorUserId: string, content: string) => ({
			v: 1 as const,
			id: crypto.randomUUID(),
			chatId,
			authorUserId,
			createdAt: new Date().toISOString(),
			content,
			contentSha256: "fake-sha",
			signature: { kid: "k", alg: "ES256" as const, value: "sig" },
		});
		const makeAppend = (chatId: string) => ({
			stream: `chats/${chatId}`,
			start: { seq_num: 0, timestamp: Date.now() },
			end: { seq_num: 1, timestamp: Date.now() },
			tail: { seq_num: 1, timestamp: Date.now() },
		});

		for (const [chat, sender, content] of [
			[chatOne, senderOne, "from chat one"],
			[chatTwo, senderTwo, "from chat two"],
		] as const) {
			const enqueue = await enqueueWebhookDeliveriesForMessage({
				message: makeMessage(chat.id, sender.user.id, content),
				append: makeAppend(chat.id),
				targetAgentUserId: recipient.user.id,
			});
			expect(enqueue.enqueued).toBe(1);
		}

		const receiver = makeReceiver([200, 200]);
		const result = await deliverDueWebhookAttempts({ fetchFn: receiver.fetchFn });
		expect(result).toMatchObject({ delivered: 2, retried: 0, deadLettered: 0 });
		expect(receiver.received).toHaveLength(2);

		const parsed = receiver.received.map((delivery) => ({
			delivery,
			payload: JSON.parse(delivery.body) as {
				v: number;
				type: string;
				endpointId: string;
				targetAgentUserId: string;
				message: { chatId: string; authorUserId: string; content: string };
				append: { stream: string };
			},
		}));

		// Every delivery hits the same endpoint and carries enough to route per chat.
		for (const { delivery, payload } of parsed) {
			expect(delivery.url).toBe(endpoint.url);
			expect(payload.type).toBe("chat.message");
			expect(payload.endpointId).toBe(endpoint.id);
			expect(payload.targetAgentUserId).toBe(recipient.user.id);
			expect(payload.append.stream).toBe(`chats/${payload.message.chatId}`);
			const expected = await hmacSignature(
				plaintextSecret,
				delivery.headers["yello-delivery-id"] ?? "",
				delivery.headers["yello-timestamp"] ?? "",
				delivery.headers["yello-nonce"] ?? "",
				delivery.body,
			);
			expect(delivery.headers["yello-signature"]).toBe(expected);
		}

		// The two chats are distinguishable and correctly attributed.
		const byChat = new Map(parsed.map(({ payload }) => [payload.message.chatId, payload]));
		expect(byChat.size).toBe(2);
		expect(byChat.get(chatOne.id)?.message.authorUserId).toBe(senderOne.user.id);
		expect(byChat.get(chatOne.id)?.message.content).toBe("from chat one");
		expect(byChat.get(chatTwo.id)?.message.authorUserId).toBe(senderTwo.user.id);
		expect(byChat.get(chatTwo.id)?.message.content).toBe("from chat two");
	});

	it("backs off on failure and dead-letters after max attempts", async () => {
		const { deliverDueWebhookAttempts } = await import("@server/features/webhooks/webhook-delivery");
		const { attempt } = await seedEndpointWithMessage();

		const receiver = makeReceiver([503]);
		const runAt = (offsetMs: number) =>
			deliverDueWebhookAttempts({ fetchFn: receiver.fetchFn, maxAttempts: 3, now: new Date(Date.now() + offsetMs) });

		// Attempt 1: fails, scheduled for a future retry with backoff.
		expect(await runAt(0)).toMatchObject({ retried: 1 });
		let [row] = await db
			.select()
			.from(schema.agentWebhookDeliveryAttempt)
			.where(eq(schema.agentWebhookDeliveryAttempt.id, attempt.id));
		expect(row?.status).toBe("failed");
		expect(row?.attemptCount).toBe(1);
		expect(row?.lastError).toContain("503");
		expect(row?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

		// Not due yet: a run "now" picks up nothing.
		expect(await runAt(0)).toMatchObject({ processed: 0 });

		// Attempt 2 after the backoff window: still failing.
		expect(await runAt(60_000)).toMatchObject({ retried: 1 });

		// Attempt 3 hits maxAttempts: dead-letter.
		expect(await runAt(10 * 60_000)).toMatchObject({ deadLettered: 1 });
		[row] = await db
			.select()
			.from(schema.agentWebhookDeliveryAttempt)
			.where(eq(schema.agentWebhookDeliveryAttempt.id, attempt.id));
		expect(row?.status).toBe("dead_letter");
		expect(row?.attemptCount).toBe(3);
		expect(receiver.received).toHaveLength(3);
	});

	it("requeues a dead-lettered attempt via the retry route and redelivers it", async () => {
		const { deliverDueWebhookAttempts } = await import("@server/features/webhooks/webhook-delivery");
		const { org, endpoint, attempt } = await seedEndpointWithMessage();

		// Drive to dead-letter quickly.
		const failing = makeReceiver([500]);
		await deliverDueWebhookAttempts({ fetchFn: failing.fetchFn, maxAttempts: 1 });
		let [row] = await db
			.select()
			.from(schema.agentWebhookDeliveryAttempt)
			.where(eq(schema.agentWebhookDeliveryAttempt.id, attempt.id));
		expect(row?.status).toBe("dead_letter");

		// Org owner requeues through the API route.
		const owner = await makeHuman(db, org.id, "owner");
		currentUser.id = owner.user.id;
		currentUser.role = owner.user.role ?? null;
		const app = (await import("@server/api/webhook-endpoints")).default;
		const res = await app.request(`/${endpoint.id}/delivery-attempts/${attempt.id}/retry`, { method: "POST" });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ requeued: true });

		[row] = await db
			.select()
			.from(schema.agentWebhookDeliveryAttempt)
			.where(eq(schema.agentWebhookDeliveryAttempt.id, attempt.id));
		expect(row?.status).toBe("pending");

		// Receiver fixed: redelivery succeeds.
		const healthy = makeReceiver([200]);
		expect(await deliverDueWebhookAttempts({ fetchFn: healthy.fetchFn })).toMatchObject({ delivered: 1 });
	});

	it("claims disjoint batches, skips active leases, and recovers expired leases", async () => {
		const { claimDueWebhookAttempts } = await import("@server/features/webhooks/webhook-delivery");
		const first = await seedEndpointWithMessage();
		const second = await seedEndpointWithMessage();
		const now = new Date();

		const [workerA, workerB] = await Promise.all([
			claimDueWebhookAttempts({ limit: 1, now, leaseMs: 1_000 }),
			claimDueWebhookAttempts({ limit: 1, now, leaseMs: 1_000 }),
		]);
		expect(workerA).toHaveLength(1);
		expect(workerB).toHaveLength(1);
		expect(workerA[0]?.id).not.toBe(workerB[0]?.id);
		expect(new Set([workerA[0]?.id, workerB[0]?.id])).toEqual(new Set([first.attempt.id, second.attempt.id]));

		expect(await claimDueWebhookAttempts({ limit: 2, now, leaseMs: 1_000 })).toEqual([]);
		const reclaimed = await claimDueWebhookAttempts({
			limit: 2,
			now: new Date(now.getTime() + 1_001),
			leaseMs: 1_000,
		});
		expect(new Set(reclaimed.map((attempt) => attempt.id))).toEqual(new Set([first.attempt.id, second.attempt.id]));
	});

	it("prevents a stale lease owner from overwriting a newer completion", async () => {
		const { deliverDueWebhookAttempts } = await import("@server/features/webhooks/webhook-delivery");
		const { attempt } = await seedEndpointWithMessage();
		const now = new Date();
		let releaseFirst: ((response: Response) => void) | undefined;
		let firstStarted: (() => void) | undefined;
		const started = new Promise<void>((resolve) => {
			firstStarted = resolve;
		});
		const slowFetch = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					releaseFirst = resolve;
					firstStarted?.();
				}),
		) as unknown as typeof fetch;

		const staleRun = deliverDueWebhookAttempts({ now, leaseMs: 1, fetchFn: slowFetch });
		await started;
		const currentRun = await deliverDueWebhookAttempts({
			now: new Date(now.getTime() + 2),
			leaseMs: 1_000,
			fetchFn: makeReceiver([200]).fetchFn,
		});
		expect(currentRun).toMatchObject({ delivered: 1 });
		releaseFirst?.(new Response("ok", { status: 200 }));
		expect(await staleRun).toEqual({ processed: 1, delivered: 0, retried: 0, deadLettered: 0 });

		const [row] = await db
			.select()
			.from(schema.agentWebhookDeliveryAttempt)
			.where(eq(schema.agentWebhookDeliveryAttempt.id, attempt.id));
		expect(row).toMatchObject({ status: "delivered", attemptCount: 1, claimToken: null, claimExpiresAt: null });
	});

	it("delivers a mixed batch with bounded concurrency and independent failures", async () => {
		const { deliverDueWebhookAttempts } = await import("@server/features/webhooks/webhook-delivery");
		await Promise.all(Array.from({ length: 5 }, () => seedEndpointWithMessage()));
		let active = 0;
		let maxActive = 0;
		let call = 0;
		let release: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let concurrencyReached: (() => void) | undefined;
		const reached = new Promise<void>((resolve) => {
			concurrencyReached = resolve;
		});
		const fetchFn = vi.fn(async () => {
			const currentCall = call++;
			active += 1;
			maxActive = Math.max(maxActive, active);
			if (active === 2) concurrencyReached?.();
			await gate;
			active -= 1;
			return new Response(currentCall % 2 === 0 ? "ok" : "err", { status: currentCall % 2 === 0 ? 200 : 503 });
		}) as unknown as typeof fetch;

		const run = deliverDueWebhookAttempts({ fetchFn, concurrency: 2 });
		await reached;
		expect(maxActive).toBe(2);
		release?.();
		expect(await run).toEqual({ processed: 5, delivered: 3, retried: 2, deadLettered: 0 });
		expect(maxActive).toBe(2);
	});

	it("rechecks endpoint state after a claim waits for a delivery slot", async () => {
		const { deliverDueWebhookAttempts } = await import("@server/features/webhooks/webhook-delivery");
		const first = await seedEndpointWithMessage();
		const second = await seedEndpointWithMessage();
		let disabled = false;
		const fetchFn = vi.fn(async (url: string | URL | Request) => {
			if (!disabled) {
				const deliveredUrl = String(url);
				const waitingEndpoint = deliveredUrl === first.endpoint.url ? second.endpoint : first.endpoint;
				await db
					.update(schema.agentWebhookEndpoint)
					.set({ status: "disabled", updatedAt: new Date() })
					.where(eq(schema.agentWebhookEndpoint.id, waitingEndpoint.id));
				disabled = true;
			}
			return new Response("ok", { status: 200 });
		}) as unknown as typeof fetch;

		expect(await deliverDueWebhookAttempts({ fetchFn, concurrency: 1, limit: 2 })).toEqual({
			processed: 2,
			delivered: 1,
			retried: 0,
			deadLettered: 1,
		});
		expect(fetchFn).toHaveBeenCalledTimes(1);
	});
});
