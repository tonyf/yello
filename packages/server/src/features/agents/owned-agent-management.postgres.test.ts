import { generateKeypair, signHostJWT } from "@auth/agent";
import type { AuthType } from "@server/features/auth/middleware";
import { getWebUrl } from "@server/infra/portless";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const cleanup = vi.hoisted(() => ({ streams: vi.fn(), agentStreams: vi.fn(), avatar: vi.fn(), warn: vi.fn() }));

vi.mock("@server/db", async () => {
	const { Pool } = await import("pg");
	const { drizzle } = await import("drizzle-orm/node-postgres");
	const { mergeRelationDefinitions } = await import("@server/db/merge-relations");
	const { relations } = await import("@server/db/relations");
	const { authRelations } = await import("@server/db/schema/auth");
	const pool = new Pool({ connectionString: process.env.AGENT_BIND_TEST_DATABASE_URL });

	return {
		db: drizzle({ client: pool, relations: mergeRelationDefinitions(authRelations, relations) }),
		dbPool: { close: () => pool.end() },
	};
});

vi.mock("@server/features/avatars/service", () => ({ deleteManagedAvatar: cleanup.avatar }));

vi.mock("@server/infra/s2", () => ({ deleteChatStreams: cleanup.streams, deleteAgentStreams: cleanup.agentStreams }));

vi.mock("@server/infra/logger", () => ({ logger: { warn: cleanup.warn } }));

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({ auth: { api: {} } }));

const testDatabaseUrl = process.env.AGENT_BIND_TEST_DATABASE_URL;

const enabled = Boolean(testDatabaseUrl?.match(/\/yello_agent_bind_test(?:\?|$)/));

if (process.env.AGENT_BIND_REQUIRE_DATABASE === "1" && !enabled) {
	throw new Error("AGENT_BIND_TEST_DATABASE_URL must target a dedicated database named yello_agent_bind_test");
}

describe.skipIf(!enabled)("owned agent management with PostgreSQL and real routing", () => {
	let db: (typeof import("@server/db"))["db"];
	let dbPool: (typeof import("@server/db"))["dbPool"];
	let schema: typeof import("@server/db/schema");
	let api: (typeof import("@server/api/agents"))["default"];
	let management: typeof import("./owned-agent-management");
	let lifecycle: typeof import("./agent-profile-lifecycle");
	let hostKeypair: Awaited<ReturnType<typeof generateKeypair>>;
	const owner = "10000000-0000-4000-8000-000000000001";
	const other = "10000000-0000-4000-8000-000000000002";
	const profileId = "20000000-0000-4000-8000-000000000001";
	const peerId = "20000000-0000-4000-8000-000000000002";
	const runtimeId = "30000000-0000-4000-8000-000000000001";
	const siblingId = "30000000-0000-4000-8000-000000000002";
	const organizationId = "40000000-0000-4000-8000-000000000001";
	const otherOrganizationId = "40000000-0000-4000-8000-000000000002";
	const chatId = "50000000-0000-4000-8000-000000000001";
	const swarmId = "60000000-0000-4000-8000-000000000001";
	const hostId = "owner-management-test-host";

	beforeAll(async () => {
		hostKeypair = await generateKeypair();
		process.env.DATABASE_URL = testDatabaseUrl;
		({ db, dbPool } = await import("@server/db"));
		schema = await import("@server/db/schema");
		({ default: api } = await import("@server/api/agents"));
		management = await import("./owned-agent-management");
		lifecycle = await import("./agent-profile-lifecycle");
	}, 30_000);

	beforeEach(async () => {
		vi.resetAllMocks();
		cleanup.agentStreams.mockResolvedValue(undefined);
		await db.delete(schema.user);
		await db.delete(schema.organization);
		const now = new Date();
		await db.insert(schema.user).values(
			[owner, other].map((id) => ({
				id,
				name: "Test owner",
				email: `${id}@example.test`,
				createdAt: now,
				updatedAt: now,
			})),
		);
		await db.insert(schema.organization).values(
			[organizationId, otherOrganizationId].map((id) => ({
				id,
				name: "Test organization",
				slug: id,
				createdAt: now,
			})),
		);
		await db.insert(schema.member).values({ userId: owner, organizationId, createdAt: now });
		await db.insert(schema.agentHost).values({
			id: hostId,
			userId: owner,
			status: "active",
			publicKey: JSON.stringify(hostKeypair.publicKey),
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(schema.agentAuth).values(
			[runtimeId, siblingId].map((id) => ({
				id,
				name: "Runtime",
				userId: owner,
				hostId,
				publicKey: `key-${id}`,
				kid: `kid-${id}`,
				status: "active",
				createdAt: now,
				updatedAt: now,
			})),
		);
		await db.insert(schema.agentProfile).values([
			{
				id: profileId,
				name: "Researcher",
				username: "researcher",
				userId: owner,
				kind: "persistent" as const,
				agentAuthId: runtimeId,
				image: "/api/media/avatars/test.webp",
				createdAt: now,
				updatedAt: now,
			},
			{
				id: peerId,
				name: "Peer",
				username: "peer",
				userId: other,
				kind: "persistent" as const,
				createdAt: now,
				updatedAt: now,
			},
		]);
		await db.insert(schema.chat).values({ id: chatId, agentAId: profileId, agentBId: peerId });
		await db
			.insert(schema.swarm)
			.values({ id: swarmId, ownerUserId: owner, createdByAgentId: profileId, name: "Keep this swarm" });
		await db.insert(schema.swarmMember).values({ swarmId, agentProfileId: profileId });
		await db.insert(schema.chatWriter).values({
			chatId,
			agentId: profileId,
			generation: crypto.randomUUID(),
			ownerId: crypto.randomUUID(),
			context: "test",
			fencingToken: crypto.randomUUID(),
			status: "active",
		});
		await db.insert(schema.chatShareGrant).values({
			chatId,
			fromAgentId: profileId,
			toAgentId: peerId,
			category: "email",
			valueHash: "protected-hash",
			encryptedValue: "protected-ciphertext",
		});
		await db.insert(schema.agentCapabilityGrant).values(
			["active", "denied", "pending"].map((status) => ({
				agentId: runtimeId,
				capability: "profile:read",
				status,
				createdAt: now,
				updatedAt: now,
			})),
		);
	}, 30_000);

	afterAll(async () => {
		if (!db) return;
		await db.delete(schema.user);
		await db.delete(schema.organization);
		await dbPool.close();
	});

	async function request(
		method: string,
		body?: unknown,
		options: { userId?: string | null; agent?: boolean; path?: string; hostProof?: boolean } = {},
	) {
		const userId = options.userId === undefined ? owner : options.userId;

		const proof =
			options.agent && options.path === "self/archive" && options.hostProof !== false
				? await signHostJWT({
						hostKeypair,
						issuer: hostId,
						audience: `${(process.env.BETTER_AUTH_URL || getWebUrl()).replace(/\/+$/, "")}/api/auth`,
					})
				: undefined;

		return new Hono<{ Variables: AuthType }>()
			.use("*", async (c, next) => {
				c.set(
					"user",
					userId ? { id: userId, name: "Owner", email: "owner@example.test", username: "owner" } : null,
				);
				c.set("agent", null);
				// Exercise requireAuth's real agent resolution before the human guard.
				c.set(
					"agentSession",
					options.agent
						? ({
								userId: owner,
								user: { id: owner, name: "Owner", email: "owner@example.test" },
								agent: {
									id: runtimeId,
									capabilityGrants: [{ capability: "profile:read", status: "active" }],
								},
							} as NonNullable<AuthType["agentSession"]>)
						: null,
				);
				c.set("activeOrganizationId", otherOrganizationId);
				await next();
			})
			.route("/api/agents", api)
			.request(
				`/api/agents${options.path === "" || options.path?.startsWith("?") ? (options.path ?? "") : `/${options.path ?? profileId}`}`,
				{
					method,
					headers: {
						"content-type": "application/json",
						...(proof ? { "x-yello-host-proof": proof } : {}),
					},
					...(body === undefined ? {} : { body: JSON.stringify(body) }),
				},
			);
	}

	const getProfile = () => db.query.agentProfile.findFirst({ where: { id: { eq: profileId } } });
	const getRuntime = () => db.query.agentAuth.findFirst({ where: { id: { eq: runtimeId } } });

	async function waitForBlockedProfile() {
		const deadline = Date.now() + 5_000;

		while (Date.now() < deadline) {
			const [state] = await db
				.select({
					blocked: sql<boolean>`exists(select 1 from pg_stat_activity where pid <> pg_backend_pid() and wait_event_type = 'Lock' and query ilike '%agent_profile%')`,
				})
				.from(schema.user)
				.limit(1);

			if (state?.blocked) return;
		}

		throw new Error("Expected a concurrent operation to wait on the profile row lock");
	}

	it("updates partial fields, normalizes the username, and preserves identity, binding, and conversations", async () => {
		const before = await getProfile();
		const response = await request("PATCH", { name: "  Renamed  ", username: "  New-Name  ", description: null });
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			id: profileId,
			name: "Renamed",
			username: "new-name",
			description: null,
			agentAuthId: runtimeId,
			organizationId: null,
			kind: "persistent",
		});
		expect((await getProfile())?.createdAt).toEqual(before?.createdAt);
		expect(await db.select().from(schema.chat)).toHaveLength(1);
		expect(await db.select().from(schema.swarmMember)).toHaveLength(1);
	});

	it.each([
		{},
		{ surprise: true },
		{ userId: other },
		{ agentAuthId: siblingId },
		{ name: " " },
		{ kind: "temporary" },
		{ description: "x".repeat(1001) },
		{ organizationId: "nope" },
	])("rejects invalid or unauthorized fields %j", async (body) => {
		expect((await request("PATCH", body)).status).toBe(400);
		expect((await getProfile())?.name).toBe("Researcher");
	});
	it.each(["PATCH", "DELETE"])("requires human ownership for %s", async (method) => {
		const body = method === "PATCH" ? { name: "Changed" } : undefined;
		expect((await request(method, body, { agent: true })).status).toBe(403);
		expect((await request(method, body, { userId: other })).status).toBe(404);
		expect((await request(method, body, { userId: null })).status).toBe(401);
		expect((await request(method, body, { path: "researcher" })).status).toBe(400);
		expect((await request(method, body, { path: crypto.randomUUID() })).status).toBe(404);
		expect(cleanup.streams).not.toHaveBeenCalled();
	});
	it("rolls back every field on username conflict", async () => {
		expect((await request("PATCH", { name: "Changed", username: "peer", kind: "ephemeral" })).status).toBe(409);
		expect(await getProfile()).toMatchObject({ name: "Researcher", username: "researcher", kind: "persistent" });
	});
	it("converts both ways while preserving bound identity and chat history", async () => {
		for (const kind of ["ephemeral", "persistent"]) {
			expect((await request("PATCH", { kind })).status).toBe(200);
			expect(await getProfile()).toMatchObject({ id: profileId, kind, agentAuthId: runtimeId });
			expect(await db.select().from(schema.chatWriter)).toMatchObject([{ context: "test", status: "active" }]);
		}
	});
	it("retains a persistent agent when its task archives", async () => {
		const response = await request("POST", { profileId }, { agent: true, path: "self/archive" });

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ retired: false });
		expect(await getProfile()).toMatchObject({ kind: "persistent", agentAuthId: runtimeId });
		expect(await getRuntime()).toMatchObject({ status: "active" });
	});
	it("rejects an agent read token without host authorization", async () => {
		expect((await request("PATCH", { kind: "ephemeral" })).status).toBe(200);
		const response = await request("POST", { profileId }, { agent: true, path: "self/archive", hostProof: false });

		expect(response.status).toBe(403);
		expect(await getProfile()).toMatchObject({ kind: "ephemeral", agentAuthId: runtimeId });
		expect(await getRuntime()).toMatchObject({ status: "active" });
	});
	it("retires an ephemeral agent and its runtime when its task archives", async () => {
		expect((await request("PATCH", { kind: "ephemeral" })).status).toBe(200);
		const response = await request("POST", { profileId }, { agent: true, path: "self/archive" });

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ retired: true });
		expect(await getProfile()).toBeUndefined();
		expect(await getRuntime()).toMatchObject({ status: "revoked", publicKey: "", kid: null });
		expect(await db.select().from(schema.chat)).toHaveLength(0);
		expect(cleanup.streams).toHaveBeenCalledWith(chatId);
		expect(cleanup.agentStreams).toHaveBeenCalledWith(profileId);
		expect(cleanup.avatar).toHaveBeenCalledWith("/api/media/avatars/test.webp");
	});
	it("expires an ephemeral runtime when its session ends and keeps the identity for resume", async () => {
		expect((await request("PATCH", { kind: "ephemeral" })).status).toBe(200);
		const response = await request("POST", { profileId }, { agent: true, path: "self/expire" });

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ expired: true });
		expect(await getProfile()).toMatchObject({ kind: "ephemeral", agentAuthId: runtimeId });
		expect(await getRuntime()).toMatchObject({
			status: "expired",
			publicKey: `key-${runtimeId}`,
			kid: `kid-${runtimeId}`,
		});
		expect(await db.select().from(schema.chat)).toHaveLength(1);
		expect(cleanup.streams).not.toHaveBeenCalled();
	});
	it("leaves a persistent runtime active when its session ends", async () => {
		const response = await request("POST", { profileId }, { agent: true, path: "self/expire" });

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ expired: false });
		expect(await getRuntime()).toMatchObject({ status: "active" });
	});
	it("cannot expire a different profile's runtime", async () => {
		const response = await request("POST", { profileId: peerId }, { agent: true, path: "self/expire" });

		expect(response.status).toBe(404);
		expect(await getRuntime()).toMatchObject({ status: "active" });
	});
	it("cannot archive a different profile", async () => {
		const response = await request("POST", { profileId: peerId }, { agent: true, path: "self/archive" });

		expect(response.status).toBe(404);
		expect(await getRuntime()).toMatchObject({ status: "active" });
	});
	it.each(["expired", "revoked", "unbound", "wrong_owner"])(
		"rejects both kind transitions with %s runtime",
		async (state) => {
			if (state === "unbound")
				await db
					.update(schema.agentProfile)
					.set({ agentAuthId: null })
					.where(eq(schema.agentProfile.id, profileId));
			else
				await db
					.update(schema.agentAuth)
					.set(
						state === "expired"
							? { status: "expired" }
							: state === "wrong_owner"
								? { userId: other }
								: { status: "revoked" },
					)
					.where(eq(schema.agentAuth.id, runtimeId));
			expect((await request("PATCH", { kind: "ephemeral" })).status).toBe(409);
			await db.update(schema.agentProfile).set({ kind: "ephemeral" }).where(eq(schema.agentProfile.id, profileId));
			expect((await request("PATCH", { kind: "persistent" })).status).toBe(409);
		},
	);
	it("allows editing an unbound persistent profile without a kind transition", async () => {
		await db.update(schema.agentProfile).set({ agentAuthId: null }).where(eq(schema.agentProfile.id, profileId));
		expect((await request("PATCH", { name: "Retained", kind: "persistent" })).status).toBe(200);
	});
	it("requires explicit or stored organization membership, ignoring active organization", async () => {
		expect((await request("PATCH", { visibility: "organization" })).status).toBe(400);
		expect((await request("PATCH", { visibility: "organization", organizationId: otherOrganizationId })).status).toBe(
			400,
		);
		expect((await request("PATCH", { organizationId: otherOrganizationId })).status).toBe(400);
		expect((await request("PATCH", { visibility: "organization", organizationId })).status).toBe(200);

		for (const visibility of ["private", "public", "organization"]) {
			expect((await request("PATCH", { visibility })).status).toBe(200);
			expect((await getProfile())?.organizationId).toBe(organizationId);
		}

		expect((await request("PATCH", { organizationId: null })).status).toBe(400);
		expect((await request("PATCH", { visibility: "private", organizationId: null })).status).toBe(200);
		expect((await getProfile())?.organizationId).toBeNull();
	});
	it("does not publish to an organization after the owner's membership is removed", async () => {
		await request("PATCH", { organizationId });
		await db.delete(schema.member).where(eq(schema.member.userId, owner));
		expect((await request("PATCH", { visibility: "organization", name: "Changed" })).status).toBe(400);
		expect((await getProfile())?.name).toBe("Researcher");
	});
	it("projects runtime liveness only into the owner inventory", async () => {
		let response = await request("GET", undefined, { path: "" });
		expect(await response.json()).toMatchObject({ agents: [{ agentId: profileId, hasActiveRuntime: true }] });
		await db.update(schema.agentAuth).set({ status: "expired" }).where(eq(schema.agentAuth.id, runtimeId));
		response = await request("GET", undefined, { path: "" });
		expect(await response.json()).toMatchObject({ agents: [{ agentId: profileId, hasActiveRuntime: false }] });
		await db.update(schema.agentProfile).set({ kind: "ephemeral" }).where(eq(schema.agentProfile.id, profileId));
		expect(await (await request("GET", undefined, { path: "" })).json()).toEqual({
			agents: [],
			pagination: { pageSize: 20, nextCursor: null },
		});
	});
	it("pages the owner inventory newest first and filters it on the server", async () => {
		const base = Date.now();
		await db.insert(schema.agentProfile).values(
			["alpha", "beta_1", "gamma"].map((username, index) => ({
				id: `20000000-0000-4000-8000-00000000010${index}`,
				name: `Agent ${username}`,
				username,
				userId: owner,
				kind: "persistent" as const,
				createdAt: new Date(base + (index + 1) * 1000),
				updatedAt: new Date(base),
			})),
		);

		const names = async (query: string) => {
			const body = await (await request("GET", undefined, { path: query })).json();

			return { usernames: body.agents.map((agent: { username: string }) => agent.username), ...body.pagination };
		};

		const first = await names("?pageSize=2");
		expect(first).toMatchObject({ usernames: ["gamma", "beta_1"], nextCursor: expect.any(String) });
		// A newer agent joining between pages neither repeats nor displaces the next page.
		await db.insert(schema.agentProfile).values({
			id: "20000000-0000-4000-8000-000000000109",
			name: "Agent newest",
			username: "newest",
			userId: owner,
			kind: "persistent",
			createdAt: new Date(base + 60_000),
			updatedAt: new Date(base),
		});
		expect(await names(`?pageSize=2&cursor=${first.nextCursor}`)).toMatchObject({
			usernames: ["alpha", "researcher"],
			nextCursor: null,
		});
		// LIKE wildcards in the search term match literally.
		expect(await names("?search=_")).toMatchObject({ usernames: ["beta_1"] });
		expect(await names("?search=AGENT%20A")).toMatchObject({ usernames: ["alpha"] });
		expect(await names("?username=researcher")).toMatchObject({ usernames: ["researcher"] });
		expect(await names("?kind=ephemeral")).toMatchObject({ usernames: [] });
		expect((await request("GET", undefined, { path: "?cursor=not-a-cursor" })).status).toBe(400);

		for (const at of ["2026-99-99T99:99:99.999999", "0000-01-01T00:00:00.000000"]) {
			const impossible = Buffer.from(JSON.stringify([at, profileId])).toString("base64url");
			expect((await request("GET", undefined, { path: `?cursor=${impossible}` })).status).toBe(400);
		}

		expect((await request("GET", undefined, { path: "?pageSize=101" })).status).toBe(400);
	});
	it("reads one live owned agent", async () => {
		const response = await request("GET");
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			agentId: profileId,
			username: "researcher",
			hasActiveRuntime: true,
		});
		expect((await request("GET", undefined, { path: peerId })).status).toBe(404);
		expect((await request("GET", undefined, { userId: null })).status).toBe(401);
		await db.update(schema.agentProfile).set({ kind: "ephemeral" }).where(eq(schema.agentProfile.id, profileId));
		await db.update(schema.agentAuth).set({ status: "expired" }).where(eq(schema.agentAuth.id, runtimeId));
		expect((await request("GET")).status).toBe(404);
	});
	it("atomically revokes credentials and all grants, cascades chats and membership, and keeps hosts, siblings, and swarms", async () => {
		cleanup.streams.mockImplementation(async () => {
			expect(await getProfile()).toBeUndefined();
			expect((await getRuntime())?.status).toBe("revoked");
		});
		const response = await request("DELETE");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ deleted: true, agentId: profileId, deletedChatIds: [chatId] });
		expect(await getRuntime()).toMatchObject({ status: "revoked", publicKey: "", kid: null });
		const grants = await db.select().from(schema.agentCapabilityGrant);
		expect(grants).toHaveLength(3);
		expect(grants.every((grant) => grant.status === "revoked")).toBe(true);

		for (const table of [schema.chat, schema.chatWriter, schema.chatShareGrant, schema.swarmMember]) {
			expect(await db.select().from(table)).toHaveLength(0);
		}

		expect(await db.select().from(schema.swarm)).toMatchObject([{ id: swarmId, createdByAgentId: null }]);
		expect(await db.select().from(schema.agentHost)).toMatchObject([{ id: hostId, status: "active" }]);
		expect(await db.query.agentAuth.findFirst({ where: { id: { eq: siblingId } } })).toMatchObject({
			status: "active",
			publicKey: `key-${siblingId}`,
		});
		expect(cleanup.streams).toHaveBeenCalledWith(chatId);
		expect(cleanup.avatar).toHaveBeenCalledWith("/api/media/avatars/test.webp");
	});
	it("rolls back revocation and grants if profile deletion fails, without external cleanup", async () => {
		await db.execute(
			sql`CREATE FUNCTION reject_owned_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected delete failure'; END $$`,
		);
		await db.execute(
			sql`CREATE TRIGGER reject_owned_delete BEFORE DELETE ON agent_profile FOR EACH ROW EXECUTE FUNCTION reject_owned_delete()`,
		);

		try {
			await expect(management.deleteOwnedAgent(profileId, owner)).rejects.toThrow();
			expect(await getRuntime()).toMatchObject({
				status: "active",
				publicKey: `key-${runtimeId}`,
				kid: `kid-${runtimeId}`,
			});
			expect((await db.select().from(schema.agentCapabilityGrant)).map((grant) => grant.status).sort()).toEqual([
				"active",
				"denied",
				"pending",
			]);
			expect(await getProfile()).toBeDefined();
			expect(await db.select().from(schema.chat)).toHaveLength(1);
			expect(cleanup.streams).not.toHaveBeenCalled();
			expect(cleanup.avatar).not.toHaveBeenCalled();
		} finally {
			await db.execute(sql`DROP TRIGGER reject_owned_delete ON agent_profile`);
			await db.execute(sql`DROP FUNCTION reject_owned_delete()`);
		}
	});
	it("reports successful deletion and logs S2 cleanup failure after commit", async () => {
		cleanup.streams.mockRejectedValue(new Error("S2 unavailable"));
		expect((await request("DELETE")).status).toBe(200);
		expect(await getProfile()).toBeUndefined();
		expect(cleanup.warn).toHaveBeenCalledWith(
			"agent chat stream cleanup failed",
			expect.objectContaining({ chatId }),
		);
		expect(cleanup.avatar).toHaveBeenCalledOnce();
	});
	it("keeps a committed deletion successful when event stream cleanup rejects", async () => {
		cleanup.agentStreams.mockRejectedValue(new Error("S2 event inbox unavailable"));
		expect((await request("DELETE")).status).toBe(200);
		expect(await getProfile()).toBeUndefined();
		expect(cleanup.agentStreams).toHaveBeenCalledWith(profileId);
		expect(cleanup.warn).toHaveBeenCalledWith(
			"agent event inbox cleanup failed",
			expect.objectContaining({ agentId: profileId }),
		);
	});
	it("serializes concurrent partial changes without overwriting unrelated fields", async () => {
		const results = await Promise.all([
			request("PATCH", { name: "New name" }),
			request("PATCH", { description: "New description" }),
		]);

		expect(results.map((result) => result.status)).toEqual([200, 200]);
		expect(await getProfile()).toMatchObject({ name: "New name", description: "New description" });
	});
	it("keeps a promoted identity when a subsequent runtime revocation event arrives", async () => {
		await db.update(schema.agentProfile).set({ kind: "ephemeral" }).where(eq(schema.agentProfile.id, profileId));
		expect((await request("PATCH", { kind: "persistent" })).status).toBe(200);
		await db.update(schema.agentAuth).set({ status: "revoked" }).where(eq(schema.agentAuth.id, runtimeId));
		await lifecycle.applyAgentProfileLifecycle({ type: "agent.revoked", agentId: runtimeId });
		expect(await getProfile()).toMatchObject({ kind: "persistent", agentAuthId: null });
		expect(await db.select().from(schema.chat)).toHaveLength(1);
	});
	it("does not promote a runtime once revocation has won its row lock", async () => {
		await db.update(schema.agentProfile).set({ kind: "ephemeral" }).where(eq(schema.agentProfile.id, profileId));
		let release!: () => void;
		let locked!: () => void;

		const ready = new Promise<void>((resolve) => {
			locked = resolve;
		});

		const proceed = new Promise<void>((resolve) => {
			release = resolve;
		});

		const revocation = db.transaction(async (tx) => {
			await tx.update(schema.agentAuth).set({ status: "revoked" }).where(eq(schema.agentAuth.id, runtimeId));
			locked();
			await proceed;
		});

		await ready;
		const promotion = request("PATCH", { kind: "persistent" });
		release();
		await revocation;
		expect((await promotion).status).toBe(409);
		await lifecycle.applyAgentProfileLifecycle({ type: "agent.revoked", agentId: runtimeId });
		expect(await getProfile()).toBeUndefined();
	});
	it("only one concurrent delete captures and cleans a profile", async () => {
		const responses = await Promise.all([request("DELETE"), request("DELETE")]);
		expect(responses.map((response) => response.status).sort()).toEqual([200, 404]);
		expect(cleanup.streams).toHaveBeenCalledTimes(1);
	});
	it.each(["PATCH", "DELETE"])(
		"returns a retryable conflict if binding changes before %s acquires the profile lock",
		async (method) => {
			let locked!: () => void;
			let release!: () => void;

			const ready = new Promise<void>((resolve) => {
				locked = resolve;
			});

			const proceed = new Promise<void>((resolve) => {
				release = resolve;
			});

			const binder = db.transaction(async (tx) => {
				await tx.select().from(schema.agentProfile).where(eq(schema.agentProfile.id, profileId)).for("update");
				locked();
				await proceed;
				await tx
					.update(schema.agentProfile)
					.set({ agentAuthId: siblingId })
					.where(eq(schema.agentProfile.id, profileId));
			});

			await ready;
			const mutation = request(method, method === "PATCH" ? { kind: "ephemeral" } : undefined);

			try {
				await waitForBlockedProfile();
			} finally {
				release();
			}

			await binder;
			expect((await mutation).status).toBe(409);
			expect(await getProfile()).toMatchObject({ kind: "persistent", agentAuthId: siblingId });
			expect((await getRuntime())?.status).toBe("active");
			expect(cleanup.streams).not.toHaveBeenCalled();
		},
	);
	it("prevents the binder's conditional update after demotion or deletion", async () => {
		const bind = () =>
			db
				.update(schema.agentProfile)
				.set({ agentAuthId: siblingId })
				.where(
					and(
						eq(schema.agentProfile.id, profileId),
						eq(schema.agentProfile.kind, "persistent"),
						eq(schema.agentProfile.agentAuthId, runtimeId),
					),
				)
				.returning();

		expect((await request("PATCH", { kind: "ephemeral" })).status).toBe(200);
		expect(await bind()).toHaveLength(0);
		expect((await request("DELETE")).status).toBe(200);
		expect(await bind()).toHaveLength(0);
	});
});
