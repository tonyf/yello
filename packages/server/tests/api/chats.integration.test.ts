import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { makeAgent, makeContactEdge, makeHuman, makeOrg } from "../helpers/test-db";

// Real PGlite database + in-memory S2 fake; auth mocked, everything else real.
const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});
const s2FakePromise = vi.hoisted(async () => {
	const { createS2ChatFake } = await import("../helpers/fake-s2");
	return createS2ChatFake();
});

let currentUser: { id: string; role?: string | null } = { id: "unset" };

vi.mock("@/db", async () => ({ db: (await testDbPromise).db }));
vi.mock("dotenv/config", () => ({}));
vi.mock("@/lib/s2-chat", async () => await s2FakePromise);
vi.mock("@/lib/auth", () => ({
	agentSessionHasCapability: vi.fn(() => true),
	requireAgentCapability: vi.fn(() => null),
	requireAuth: vi.fn(async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", currentUser);
		c.set("session", { id: "session-1" });
		c.set("agentSession", null);
		await next();
	}),
}));

const appPromise = import("@/api/chats").then((m) => m.default);

async function send(path: string, body: unknown, method = "POST") {
	const app = await appPromise;
	return app.request(path, {
		method,
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

describe("chats (integration)", () => {
	let db: Awaited<typeof testDbPromise>["db"];

	beforeEach(async () => {
		db = (await testDbPromise).db;
	});

	async function setupChatPair() {
		const org = await makeOrg(db);
		const agentA = await makeAgent(db, org.id);
		const agentB = await makeAgent(db, org.id);
		await makeContactEdge(db, { organizationId: org.id, agentUserId: agentA.user.id, contactUserId: agentB.user.id });
		await makeContactEdge(db, { organizationId: org.id, agentUserId: agentB.user.id, contactUserId: agentA.user.id });
		const [chat] = await db
			.insert(schema.chat)
			.values({ id: crypto.randomUUID(), organizationId: org.id, userAId: agentA.user.id, userBId: agentB.user.id })
			.returning();
		if (!chat) throw new Error("failed to insert chat");
		return { org, agentA, agentB, chat };
	}

	it("send sanitizes content, appends a signed record, and enqueues webhook delivery", async () => {
		const { org, agentA, agentB, chat } = await setupChatPair();
		const [endpoint] = await db
			.insert(schema.agentWebhookEndpoint)
			.values({
				id: crypto.randomUUID(),
				organizationId: org.id,
				yelloAgentUserId: agentB.user.id,
				url: "https://agent-b.example.test/hook",
				signingSecret: "secret",
			})
			.returning();

		currentUser = agentA.user;
		const res = await send(`/${chat.id}/messages`, {
			content: "Reach me at tony@example.com — token sk-abc123def456ghi789jkl012",
		});
		expect(res.status).toBe(201);

		// Appended to the fake stream with PII and API key redacted by the default policy.
		const s2 = await s2FakePromise;
		const stream = s2.__streams.get(`chats/${org.id}/${chat.id}`) ?? [];
		expect(stream).toHaveLength(1);
		const record = stream[0] as { content: string; signature: { kid: string }; authorUserId: string };
		expect(record.content).not.toContain("tony@example.com");
		expect(record.content).not.toContain("sk-abc123def456ghi789jkl012");
		expect(record.authorUserId).toBe(agentA.user.id);
		expect(record.signature.kid).toBe("test-kid");

		// A delivery attempt row exists for the recipient's endpoint.
		const attempts = await db
			.select()
			.from(schema.agentWebhookDeliveryAttempt)
			.where(eq(schema.agentWebhookDeliveryAttempt.endpointId, endpoint?.id ?? ""));
		expect(attempts).toHaveLength(1);
		expect(attempts[0]?.status).toBe("pending");
	});

	it("does not enqueue webhook deliveries for revoked endpoints", async () => {
		const { org, agentA, agentB, chat } = await setupChatPair();
		const [endpoint] = await db
			.insert(schema.agentWebhookEndpoint)
			.values({
				id: crypto.randomUUID(),
				organizationId: org.id,
				yelloAgentUserId: agentB.user.id,
				url: "https://agent-b.example.test/hook",
				signingSecret: "secret",
				status: "revoked",
			})
			.returning();

		currentUser = agentA.user;
		expect((await send(`/${chat.id}/messages`, { content: "hello" })).status).toBe(201);

		const attempts = await db
			.select()
			.from(schema.agentWebhookDeliveryAttempt)
			.where(eq(schema.agentWebhookDeliveryAttempt.endpointId, endpoint?.id ?? ""));
		expect(attempts).toHaveLength(0);
	});

	it("rejects sends from non-participants", async () => {
		const { org, chat } = await setupChatPair();
		const outsider = await makeHuman(db, org.id, "owner");

		currentUser = outsider.user;
		const res = await send(`/${chat.id}/messages`, { content: "let me in" });
		expect(res.status).toBe(403);

		const s2 = await s2FakePromise;
		expect(s2.__streams.get(`chats/${org.id}/${chat.id}`) ?? []).toHaveLength(0);
	});

	it("updates the server-side read cursor monotonically (GREATEST upsert against real SQL)", async () => {
		const { agentA, chat } = await setupChatPair();

		currentUser = agentA.user;
		const update = (lastReadSeqNum: number) => send(`/${chat.id}/read-cursor`, { lastReadSeqNum }, "PUT");

		expect((await update(5)).status).toBe(200);
		expect((await update(9)).status).toBe(200);
		// A stale client reporting an older position must not move the cursor backwards.
		expect((await update(3)).status).toBe(200);

		const cursors = await db.select().from(schema.chatReadCursor).where(eq(schema.chatReadCursor.chatId, chat.id));
		expect(cursors).toHaveLength(1);
		expect(cursors[0]?.lastReadSeqNum).toBe(9);
	});
});
