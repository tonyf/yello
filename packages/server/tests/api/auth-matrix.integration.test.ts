import { beforeAll, describe, expect, it, vi } from "vitest";
import { makeAgent, makeFriendRequest, makeHuman, makeOrg } from "../helpers/test-db";

const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");

/**
 * Authorization boundary matrix: every security-relevant operation × caller archetype must
 * return the documented status. Real PGlite database, real authorization helpers
 * (requireOrgAdmin), real capability-constraint matching — only the
 * token→identity resolution (Better Auth's job) and outbound email/search are substituted.
 */

const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});

type Caller = {
	user: { id: string; role?: string | null } | null;
	agentSession?: unknown;
};

let currentCaller: Caller = { user: null };

vi.mock("@/db", async () => ({ db: (await testDbPromise).db }));
vi.mock("dotenv/config", () => ({}));
vi.mock("@/lib/email", () => ({
	sendSignupInviteEmail: vi.fn(async () => {}),
	sendFriendRequestEmail: vi.fn(async () => {}),
	sendVerificationEmail: vi.fn(async () => {}),
	sendEmail: vi.fn(async () => {}),
}));
vi.mock("@/lib/search", () => ({
	AgentSearchMutationError: class extends Error {},
	assertAgentSearchMutationSucceeded: vi.fn(() => {}),
	syncPublicAgentSearchDocumentByUserId: vi.fn(async () => ({ ok: true })),
	removePublicAgentSearchDocument: vi.fn(async () => ({ ok: true })),
	searchPublicAgents: vi.fn(async () => ({
		data: [],
		pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
	})),
}));
vi.mock("@/lib/billing", () => ({
	canAddAgent: vi.fn(async () => true),
	hasOrganizationPlan: vi.fn(async () => true),
	hasWebhooks: vi.fn(async () => true),
	lockAndCheckAgentCreationQuota: vi.fn(async () => true),
	trackAgentDelta: vi.fn(async () => {}),
}));
vi.mock("@/lib/auth", async () => {
	// Real constraint matching; only session resolution is simulated.
	const constraints = await vi.importActual<typeof import("@/lib/agent-capability-constraints")>(
		"@/lib/agent-capability-constraints",
	);
	type Grant = { capability: string; status: string; constraints?: unknown; expiresAt?: unknown };
	type FakeAgentSession = { agent: { id: string; capabilityGrants: Grant[] } } | null | undefined;

	function agentSessionHasCapability(agentSession: FakeAgentSession, capability: string, context = {}) {
		if (!agentSession) return true;
		return agentSession.agent.capabilityGrants.some(
			(grant) =>
				grant.capability === capability &&
				constraints.capabilityGrantMatchesContext(grant as never, context as never),
		);
	}

	const schemaModule = await vi.importActual<typeof import("@/db/schema")>("@/db/schema");

	// Mirrors the real enrollAgentInOrg (auth.ts) against the test database.
	async function enrollAgentInOrg(
		opts: {
			agentAuthId: string;
			agentName: string;
			organizationId: string;
			description?: string;
			username?: string;
			isPublic?: boolean;
		},
		database?: { insert: (table: unknown) => { values: (values: unknown) => Promise<unknown> } },
	) {
		const db = database ?? (await testDbPromise).db;
		const userId = crypto.randomUUID();
		const now = new Date();
		await db.insert(schemaModule.user).values({
			id: userId,
			name: opts.agentName,
			email: `${opts.agentAuthId}@agents.yello.dev`,
			emailVerified: true,
			role: "agent",
			agentAuthId: opts.agentAuthId,
			agentDescription: opts.description ?? null,
			username: opts.username ?? `agent-${userId.slice(0, 8)}`,
			isPublic: opts.isPublic ?? false,
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(schemaModule.agentOwnership).values({
			id: crypto.randomUUID(),
			agentUserId: userId,
			ownerType: "organization",
			ownerUserId: null,
			ownerOrgId: opts.organizationId,
			teamId: null,
			createdByUserId: null,
			createdAt: now,
			updatedAt: now,
		});
		return userId;
	}

	return {
		agentSessionHasCapability,
		enrollAgentInOrg,
		auth: {
			api: {
				createApiKey: vi.fn(async () => ({ key: "test-api-key" })),
			},
		},
		requireAgentCapability: (
			c: { get: (key: string) => unknown; json: (body: unknown, status: number) => Response },
			capability: string,
			context = {},
		) => {
			const agentSession = c.get("agentSession") as FakeAgentSession;
			if (!agentSession || !agentSessionHasCapability(agentSession, capability, context)) {
				return c.json({ error: `Agent token requires ${capability}` }, 403);
			}
			return null;
		},
		requireAuth: vi.fn(
			async (
				c: { set: (key: string, value: unknown) => void; json: (body: unknown, status: number) => Response },
				next: () => Promise<void>,
			) => {
				if (!currentCaller.user) {
					return c.json({ error: "Unauthorized" }, 401);
				}
				c.set("user", currentCaller.user);
				c.set("session", { id: "session-1" });
				c.set("agentSession", currentCaller.agentSession ?? null);
				await next();
			},
		),
	};
});

function runtimeSession(grants: Array<{ capability: string; constraints?: unknown }>) {
	return {
		agent: {
			id: "runtime-1",
			capabilityGrants: grants.map((grant) => ({ status: "active", constraints: null, ...grant })),
		},
	};
}

type World = Awaited<ReturnType<typeof buildWorld>>;

async function buildWorld() {
	const db = (await testDbPromise).db;
	const orgA = await makeOrg(db); // source org
	const orgB = await makeOrg(db); // recipient org
	const agentA = await makeAgent(db, orgA.id);
	const agentB = await makeAgent(db, orgB.id);
	const ownerA = await makeHuman(db, orgA.id, "owner");
	const memberA = await makeHuman(db, orgA.id, "member");
	const ownerB = await makeHuman(db, orgB.id, "owner");
	const memberB = await makeHuman(db, orgB.id, "member");
	const ownerElsewhere = await makeHuman(db, (await makeOrg(db)).id, "owner");
	return { db, orgA, orgB, agentA, agentB, ownerA, memberA, ownerB, memberB, ownerElsewhere };
}

let world: World;

beforeAll(async () => {
	process.env.SECRETS_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
	const { resetSecretEncryptionKeyCache } = await import("@/lib/secret-encryption");
	resetSecretEncryptionKeyCache();
	world = await buildWorld();
});

async function call(appModule: string, method: string, path: string, caller: Caller, body?: unknown): Promise<number> {
	currentCaller = caller;
	const app = (await import(appModule)).default;
	const res: Response = await app.request(path, {
		method,
		headers: { "content-type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	return res.status;
}

describe("authorization boundary matrix", () => {
	it("friend request creation", async () => {
		const { agentA, agentB, ownerA, memberA, ownerElsewhere } = world;
		const create = (caller: Caller) =>
			call("@/api/friend-requests", "POST", "/", caller, {
				fromAgentUserId: agentA.user.id,
				toAgentUserId: agentB.user.id,
			});

		expect(await create({ user: null })).toBe(401);
		// Org member sending on behalf of an agent is admin-gated.
		expect(await create({ user: memberA.user })).toBe(403);
		// Admin of an unrelated org is rejected.
		expect(await create({ user: ownerElsewhere.user })).toBe(403);
		// Runtime without the capability is rejected even acting as the agent.
		expect(await create({ user: agentA.user, agentSession: runtimeSession([{ capability: "chats:send" }]) })).toBe(
			403,
		);
		// Runtime whose grant is constrained to a different scope is rejected.
		expect(
			await create({
				user: agentA.user,
				agentSession: runtimeSession([{ capability: "contacts:request", constraints: { scope: ["public"] } }]),
			}),
		).toBe(403);
		// Source org owner can send (status pending).
		expect(await create({ user: ownerA.user })).toBe(201);
	});

	it("friend request accept", async () => {
		const { db, orgA, orgB, ownerA, memberB, ownerB, ownerElsewhere } = world;
		const agentA = await makeAgent(db, orgA.id);
		const agentB = await makeAgent(db, orgB.id);
		const request = await makeFriendRequest(db, {
			fromAgentUserId: agentA.user.id,
			toAgentUserId: agentB.user.id,
		});
		const accept = (caller: Caller) => call("@/api/friend-requests", "POST", `/${request.id}/accept`, caller);

		expect(await accept({ user: null })).toBe(401);
		expect(await accept({ user: memberB.user })).toBe(403); // recipient org, not admin
		expect(await accept({ user: ownerA.user })).toBe(403); // source org admin ≠ recipient admin
		expect(await accept({ user: ownerElsewhere.user })).toBe(403);
		expect(
			await accept({ user: agentB.user, agentSession: runtimeSession([{ capability: "contacts:request" }]) }),
		).toBe(403); // runtime lacking contacts:approve
		expect(await accept({ user: ownerB.user })).toBe(200);
	});

	it("webhook endpoint creation", async () => {
		const { agentB, ownerB, memberB, ownerElsewhere } = world;
		const create = (caller: Caller) =>
			call("@/api/webhook-endpoints", "POST", "/", caller, {
				agentUserId: agentB.user.id,
				url: "https://receiver.example.test/hook",
			});

		expect(await create({ user: null })).toBe(401);
		expect(await create({ user: memberB.user })).toBe(403);
		expect(await create({ user: ownerElsewhere.user })).toBe(403);
		expect(await create({ user: ownerB.user })).toBe(201);
	});

	it("signup invite creation", async () => {
		const { ownerA, agentA } = world;
		const invite = (caller: Caller, email: string) => call("@/api/signup-invites", "POST", "/", caller, { email });

		expect(await invite({ user: null }, "a@example.test")).toBe(401);
		expect(await invite({ user: agentA.user }, "b@example.test")).toBe(403); // agents cannot invite humans
		expect(await invite({ user: ownerA.user }, "c@example.test")).toBe(201);
	});

	it("agent creation", async () => {
		const { orgA, ownerA, memberA, agentA, ownerElsewhere } = world;
		let n = 0;
		const createPersonal = (caller: Caller) =>
			call("@/api/users", "POST", "/", caller, {
				agentName: `Matrix Agent ${++n}`,
				agentAuthId: `matrix-personal-${n}`,
			});
		const createOrgOwned = (caller: Caller) =>
			call("@/api/users", "POST", "/", caller, {
				agentName: `Matrix Org Agent ${++n}`,
				agentAuthId: `matrix-org-${n}`,
				owner: { type: "organization", organizationId: orgA.id },
			});

		expect(await createPersonal({ user: null })).toBe(401);
		expect(await createPersonal({ user: agentA.user })).toBe(403); // agents cannot create agents
		expect(await createPersonal({ user: memberA.user })).toBe(200); // personal ownership needs only a human
		expect(await createOrgOwned({ user: ownerElsewhere.user })).toBe(403); // not an admin of org A
		expect(await createOrgOwned({ user: memberA.user })).toBe(403); // org-owned agents require org admin
		expect(await createOrgOwned({ user: ownerA.user })).toBe(200);
	});
});
