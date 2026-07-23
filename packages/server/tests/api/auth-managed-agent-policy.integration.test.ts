import * as schema from "@server/db/schema";
import type { AuthType } from "@server/features/auth/auth";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { makeAgent, makeMember, makeOrg, makePersonalAgent, makeUser } from "../helpers/test-db";

const { mockAuthHandler, testDbPromise } = vi.hoisted(() => ({
	mockAuthHandler: vi.fn(),
	testDbPromise: (async () => {
		const { createTestDb } = await import("../helpers/test-db");
		return createTestDb();
	})(),
}));

vi.mock("@server/db", async () => ({ db: (await testDbPromise).db }));
vi.mock("@server/features/auth/auth", () => ({
	auth: { handler: (...args: unknown[]) => mockAuthHandler(...args) },
}));
vi.mock("dotenv/config", () => ({}));

const { default: authRouter } = await import("@server/api/auth");
const admin = { id: "global-admin", role: "admin" } as NonNullable<AuthType["user"]>;
const session = { id: "admin-session", userId: admin.id } as NonNullable<AuthType["session"]>;
const app = new Hono<{ Variables: AuthType }>()
	.use("*", async (c, next) => {
		c.set("user", admin);
		c.set("session", session);
		c.set("agentSession", null);
		await next();
	})
	.route("/api/auth", authRouter);

async function snapshotLifecycle(agentUserId: string, ownerUserId: string, chatId: string) {
	const { db } = await testDbPromise;
	return {
		users: await db
			.select({ id: schema.user.id, role: schema.user.role })
			.from(schema.user)
			.where(eq(schema.user.id, agentUserId)),
		owner: await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.id, ownerUserId)),
		chat: await db.select({ id: schema.chat.id }).from(schema.chat).where(eq(schema.chat.id, chatId)),
		ownership: await db
			.select({ id: schema.agentOwnership.id })
			.from(schema.agentOwnership)
			.where(eq(schema.agentOwnership.agentUserId, agentUserId)),
		cleanup: await db
			.select({ id: schema.externalSyncJob.id })
			.from(schema.externalSyncJob)
			.where(eq(schema.externalSyncJob.kind, "s2_chat_stream_delete")),
	};
}

beforeEach(() => {
	mockAuthHandler.mockReset();
});

describe("mounted Better Auth managed-agent policy", () => {
	test.each([
		"agent",
		"personal owner",
	] as const)("rejects generic admin deletion of a managed %s without lifecycle side effects", async (targetKind) => {
		const { db } = await testDbPromise;
		const suffix = `${targetKind.replace(" ", "-")}-${crypto.randomUUID()}`;
		const owner = await makeUser(db, { id: `owner-${suffix}`, username: `owner-${suffix}` });
		const agent = await makePersonalAgent(db, owner.id, {
			id: `agent-${suffix}`,
			username: `agent-${suffix}`,
		});
		const peer = await makeUser(db, { id: `peer-${suffix}`, username: `peer-${suffix}` });
		const chatId = `chat-${suffix}`;
		await db.insert(schema.chat).values({ id: chatId, userAId: agent.user.id, userBId: peer.id });
		await db.delete(schema.externalSyncJob);
		const before = await snapshotLifecycle(agent.user.id, owner.id, chatId);

		mockAuthHandler.mockImplementation(async (request: Request) => {
			const body = (await request.json()) as { userId: string };
			await db.delete(schema.user).where(eq(schema.user.id, body.userId));
			return new Response(JSON.stringify({ success: true }), { status: 200 });
		});

		const targetId = targetKind === "agent" ? agent.user.id : owner.id;
		const response = await app.request("/api/auth/admin/remove-user", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ userId: targetId }),
		});

		expect(response.status).toBe(403);
		expect(mockAuthHandler).not.toHaveBeenCalled();
		expect(await snapshotLifecycle(agent.user.id, owner.id, chatId)).toEqual(before);
	});

	test.each([
		["managed agent", "/admin/set-role", "agent", { role: "user" }],
		["managed agent", "/admin/update-user", "agent", { data: { role: "user" } }],
		["personal agent owner", "/admin/set-role", "owner", { role: "agent" }],
		["personal agent owner", "/admin/update-user", "owner", { data: { role: "agent" } }],
	] as const)("rejects role drift for a %s through %s", async (_label, path, targetKind, payload) => {
		const { db } = await testDbPromise;
		const suffix = crypto.randomUUID();
		const owner = await makeUser(db, { id: `role-owner-${suffix}`, username: `role-owner-${suffix}` });
		const agent = await makePersonalAgent(db, owner.id, {
			id: `role-agent-${suffix}`,
			username: `role-agent-${suffix}`,
		});
		const targetId = targetKind === "agent" ? agent.user.id : owner.id;
		const originalRole = targetKind === "agent" ? agent.user.role : owner.role;
		const attemptedRole = targetKind === "agent" ? "user" : "agent";
		mockAuthHandler.mockImplementation(async () => {
			await db.update(schema.user).set({ role: attemptedRole }).where(eq(schema.user.id, targetId));
			return new Response(JSON.stringify({ success: true }), { status: 200 });
		});

		const response = await app.request(`/api/auth${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ userId: targetId, ...payload }),
		});

		expect(response.status).toBe(403);
		expect(mockAuthHandler).not.toHaveBeenCalled();
		expect(await db.select({ role: schema.user.role }).from(schema.user).where(eq(schema.user.id, targetId))).toEqual(
			[{ role: originalRole }],
		);
	});

	test("allows a personal agent owner's non-agent global role change", async () => {
		const { db } = await testDbPromise;
		const suffix = crypto.randomUUID();
		const owner = await makeUser(db, { id: `admin-owner-${suffix}`, username: `admin-owner-${suffix}` });
		await makePersonalAgent(db, owner.id, {
			id: `admin-agent-${suffix}`,
			username: `admin-agent-${suffix}`,
		});
		mockAuthHandler.mockImplementation(async () => {
			await db.update(schema.user).set({ role: "admin" }).where(eq(schema.user.id, owner.id));
			return new Response(JSON.stringify({ success: true }), { status: 200 });
		});

		const response = await app.request("/api/auth/admin/set-role", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ userId: owner.id, role: "admin" }),
		});

		expect(response.status).toBe(200);
		expect(mockAuthHandler).toHaveBeenCalledOnce();
		expect(await db.select({ role: schema.user.role }).from(schema.user).where(eq(schema.user.id, owner.id))).toEqual(
			[{ role: "admin" }],
		);
	});

	test.each([
		["/admin/set-role", { role: "agent" }, "role"],
		["/admin/set-role", { role: "agent,user" }, "composite-role"],
		["/admin/update-user", { data: { role: "agent" } }, "role"],
		["/admin/ban-user", { banReason: "test" }, "ban"],
		["/admin/update-user", { data: { banned: true } }, "ban"],
	] as const)("rejects %s when it would disable the final manager of an agent-owning organization", async (path, payload, mutation) => {
		const { db } = await testDbPromise;
		const suffix = crypto.randomUUID();
		const organization = await makeOrg(db, { id: `transition-org-${suffix}`, slug: `transition-org-${suffix}` });
		const owner = await makeUser(db, { id: `transition-owner-${suffix}`, username: `transition-owner-${suffix}` });
		await makeMember(db, { organizationId: organization.id, userId: owner.id, role: "owner" });
		await makeAgent(db, organization.id, {
			id: `transition-agent-${suffix}`,
			username: `transition-agent-${suffix}`,
		});
		mockAuthHandler.mockImplementation(async () => {
			await db
				.update(schema.user)
				.set(
					mutation === "role"
						? { role: "agent" }
						: mutation === "composite-role"
							? { role: "agent,user" }
							: { banned: true },
				)
				.where(eq(schema.user.id, owner.id));
			return new Response(JSON.stringify({ success: true }), { status: 200 });
		});

		const response = await app.request(`/api/auth${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ userId: owner.id, ...payload }),
		});

		expect(response.status).toBe(403);
		expect(mockAuthHandler).not.toHaveBeenCalled();
		expect(
			await db
				.select({ role: schema.user.role, banned: schema.user.banned })
				.from(schema.user)
				.where(eq(schema.user.id, owner.id)),
		).toEqual([{ role: owner.role, banned: owner.banned }]);
	});

	test.each([
		["agent role assignment", "/admin/set-role", { role: "agent,user" }, "role"],
		["ban", "/admin/ban-user", { banReason: "test" }, "ban"],
	] as const)("allows a replaceable organization manager's %s", async (_label, path, payload, mutation) => {
		const { db } = await testDbPromise;
		const suffix = crypto.randomUUID();
		const organization = await makeOrg(db, { id: `safe-org-${suffix}`, slug: `safe-org-${suffix}` });
		const owner = await makeUser(db, { id: `safe-owner-${suffix}`, username: `safe-owner-${suffix}` });
		const replacement = await makeUser(db, { id: `safe-admin-${suffix}`, username: `safe-admin-${suffix}` });
		await makeMember(db, { organizationId: organization.id, userId: owner.id, role: "owner" });
		await makeMember(db, { organizationId: organization.id, userId: replacement.id, role: "admin" });
		await makeAgent(db, organization.id, { id: `safe-agent-${suffix}`, username: `safe-agent-${suffix}` });
		mockAuthHandler.mockImplementation(async () => {
			await db
				.update(schema.user)
				.set(mutation === "role" ? { role: "agent,user" } : { banned: true })
				.where(eq(schema.user.id, owner.id));
			return new Response(JSON.stringify({ success: true }), { status: 200 });
		});

		const response = await app.request(`/api/auth${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ userId: owner.id, ...payload }),
		});

		expect(response.status).toBe(200);
		expect(mockAuthHandler).toHaveBeenCalledOnce();
		expect(
			await db
				.select({ role: schema.user.role, banned: schema.user.banned })
				.from(schema.user)
				.where(eq(schema.user.id, owner.id)),
		).toEqual([
			mutation === "role" ? { role: "agent,user", banned: owner.banned } : { role: owner.role, banned: true },
		]);
	});

	test("allows banning the final organization manager when the organization owns no agents", async () => {
		const { db } = await testDbPromise;
		const suffix = crypto.randomUUID();
		const organization = await makeOrg(db, { id: `ban-empty-org-${suffix}`, slug: `ban-empty-org-${suffix}` });
		const owner = await makeUser(db, { id: `ban-empty-owner-${suffix}`, username: `ban-empty-owner-${suffix}` });
		await makeMember(db, { organizationId: organization.id, userId: owner.id, role: "owner" });
		mockAuthHandler.mockImplementation(async () => {
			await db.update(schema.user).set({ banned: true }).where(eq(schema.user.id, owner.id));
			return new Response(JSON.stringify({ success: true }), { status: 200 });
		});

		const response = await app.request("/api/auth/admin/ban-user", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ userId: owner.id, banReason: "test" }),
		});

		expect(response.status).toBe(200);
		expect(mockAuthHandler).toHaveBeenCalledOnce();
		expect(
			await db.select({ banned: schema.user.banned }).from(schema.user).where(eq(schema.user.id, owner.id)),
		).toEqual([{ banned: true }]);
	});

	test("rejects deleting the final live manager of an agent-owning organization", async () => {
		const { db } = await testDbPromise;
		const suffix = crypto.randomUUID();
		const organization = await makeOrg(db, { id: `managed-org-${suffix}`, slug: `managed-org-${suffix}` });
		const owner = await makeUser(db, { id: `org-owner-${suffix}`, username: `org-owner-${suffix}` });
		await makeMember(db, { organizationId: organization.id, userId: owner.id, role: "owner" });
		const agent = await makeAgent(db, organization.id, {
			id: `org-agent-${suffix}`,
			username: `org-agent-${suffix}`,
		});

		mockAuthHandler.mockImplementation(async () => {
			await db.delete(schema.user).where(eq(schema.user.id, owner.id));
			return new Response(JSON.stringify({ success: true }), { status: 200 });
		});

		const response = await app.request("/api/auth/admin/remove-user", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ userId: owner.id }),
		});

		expect(response.status).toBe(403);
		expect(mockAuthHandler).not.toHaveBeenCalled();
		expect(await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.id, owner.id))).toEqual([
			{ id: owner.id },
		]);
		expect(
			await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.id, agent.user.id)),
		).toEqual([{ id: agent.user.id }]);
	});

	test("allows deleting an organization manager when another live human manager remains", async () => {
		const { db } = await testDbPromise;
		const suffix = crypto.randomUUID();
		const organization = await makeOrg(db, { id: `shared-org-${suffix}`, slug: `shared-org-${suffix}` });
		const owner = await makeUser(db, { id: `shared-owner-${suffix}`, username: `shared-owner-${suffix}` });
		const replacement = await makeUser(db, {
			id: `shared-admin-${suffix}`,
			username: `shared-admin-${suffix}`,
		});
		await makeMember(db, { organizationId: organization.id, userId: owner.id, role: "owner" });
		await makeMember(db, { organizationId: organization.id, userId: replacement.id, role: "admin" });
		const agent = await makeAgent(db, organization.id, {
			id: `shared-agent-${suffix}`,
			username: `shared-agent-${suffix}`,
		});

		mockAuthHandler.mockImplementation(async () => {
			await db.delete(schema.user).where(eq(schema.user.id, owner.id));
			return new Response(JSON.stringify({ success: true }), { status: 200 });
		});

		const response = await app.request("/api/auth/admin/remove-user", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ userId: owner.id }),
		});

		expect(response.status).toBe(200);
		expect(mockAuthHandler).toHaveBeenCalledOnce();
		expect(await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.id, owner.id))).toEqual([]);
		expect(
			await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.id, agent.user.id)),
		).toEqual([{ id: agent.user.id }]);
	});

	test("allows deleting the final organization manager when the organization owns no agents", async () => {
		const { db } = await testDbPromise;
		const suffix = crypto.randomUUID();
		const organization = await makeOrg(db, { id: `empty-org-${suffix}`, slug: `empty-org-${suffix}` });
		const owner = await makeUser(db, { id: `empty-owner-${suffix}`, username: `empty-owner-${suffix}` });
		await makeMember(db, { organizationId: organization.id, userId: owner.id, role: "owner" });

		mockAuthHandler.mockImplementation(async () => {
			await db.delete(schema.user).where(eq(schema.user.id, owner.id));
			return new Response(JSON.stringify({ success: true }), { status: 200 });
		});

		const response = await app.request("/api/auth/admin/remove-user", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ userId: owner.id }),
		});

		expect(response.status).toBe(200);
		expect(mockAuthHandler).toHaveBeenCalledOnce();
		expect(await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.id, owner.id))).toEqual([]);
	});
});
