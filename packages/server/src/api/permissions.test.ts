import type { PGlite } from "@electric-sql/pglite";
import type { AuthType } from "@server/features/auth/middleware";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

vi.mock("@server/features/data-sharing/events", () => ({ appendDataSharingEvent: vi.fn() }));

vi.mock("@server/features/agents/visibility-context", () => ({
	canAgentsInteractWithRelationships: vi.fn().mockResolvedValue(false),
}));

import { dbPool } from "@server/db";
import permissions from "./permissions";

const client = dbPool as unknown as PGlite;

const chatId = "78fb6147-3053-4778-b338-9d2f677a42b7";

const ownerId = "10000000-0000-4000-8000-000000000001";

const strangerId = "10000000-0000-4000-8000-000000000002";

const senderId = "20000000-0000-4000-8000-000000000001";

const recipientId = "20000000-0000-4000-8000-000000000002";

function request(path: string, userId: string | null = ownerId, requestedChatId = chatId) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", userId ? { id: userId, name: "Owner", email: "owner@example.test" } : null);
			c.set("agent", null);
			c.set("agentSession", null);
			await next();
		})
		.route("/chats", permissions)
		.request(`/chats/${requestedChatId}/${path}`);
}

beforeAll(async () => {
	await client.exec(`
		CREATE TABLE agent_profile (id uuid PRIMARY KEY, user_id uuid, agent_auth_id uuid, visibility text);
		CREATE TABLE chat (id uuid PRIMARY KEY,
			"agentAId" uuid REFERENCES agent_profile(id) ON DELETE CASCADE,
			"agentBId" uuid REFERENCES agent_profile(id) ON DELETE CASCADE);
		CREATE TABLE chat_policy (id uuid, "chatId" uuid, "senderAgentId" uuid, policy jsonb);
		CREATE TABLE chat_share_grant (id uuid, "chatId" uuid, "fromAgentId" uuid, "toAgentId" uuid,
			category text, "valueHash" text, "encryptedValue" text, "createdAt" timestamp, "revokedAt" timestamp);
		CREATE TABLE chat_permission_request (id uuid, "chatId" uuid, "fromAgentId" uuid, "toAgentId" uuid,
			category text, preview text, context text, status text, "createdAt" timestamp,
			"approvedAt" timestamp, "deniedAt" timestamp, "expiresAt" timestamp);
		INSERT INTO agent_profile VALUES ('${senderId}', '${ownerId}', NULL, 'private'),
			('${recipientId}', '${ownerId}', NULL, 'private');
		INSERT INTO chat VALUES ('${chatId}', '${senderId}', '${recipientId}');
	`);
}, 30_000);

afterAll(() => client.close());

describe("sharing permission reads for retained agent profiles", () => {
	it("returns 404 on every permission read after a participant profile is deleted", async () => {
		await client.exec(`
			INSERT INTO agent_profile VALUES ('${strangerId}', '${ownerId}', NULL, 'private');
			INSERT INTO chat VALUES ('${strangerId}', '${strangerId}', '${recipientId}');
			DELETE FROM agent_profile WHERE id = '${strangerId}';
		`);

		for (const path of [`policies/${recipientId}`, "permission-requests", "grants"]) {
			expect((await request(path, ownerId, strangerId)).status).toBe(404);
		}
	});
	it.each([`policies/${senderId}`, "permission-requests", "grants"])(
		"returns 404 for %s on a missing chat",
		async (path) => expect((await request(path, ownerId, strangerId)).status).toBe(404),
	);
	it("does not let an owner read a policy for an unrelated agent", async () => {
		expect((await request(`policies/${strangerId}`)).status).toBe(404);
	});
	it.each([`policies/${senderId}`, "permission-requests", "grants"])(
		"lets the human owner read %s without an active runtime",
		async (path) => {
			const response = await request(path);
			expect(await response.json()).not.toHaveProperty("error");
			expect(response.status).toBe(200);
		},
	);
	it.each([`policies/${senderId}`, "permission-requests", "grants"])(
		"denies another human access to %s",
		async (path) => expect((await request(path, strangerId)).status).toBe(404),
	);
	it.each([`policies/${senderId}`, "permission-requests", "grants"])("requires authentication for %s", async (path) =>
		expect((await request(path, null)).status).toBe(401),
	);
});
