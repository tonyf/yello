import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import {
	makeAgent,
	makeContactEdge,
	makeContactRequest,
	makeHuman,
	makeMember,
	makeOrg,
	makePersonalAgent,
	makeUser,
} from "../helpers/test-db";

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
	sendContactRequestEmail: vi.fn(async () => {}),
	sendVerificationEmail: vi.fn(async () => {}),
	sendEmail: vi.fn(async () => {}),
}));
vi.mock("@/lib/search", () => ({
	AgentSearchMutationError: class extends Error {},
	DirectoryCursorError: class extends Error {},
	MAX_DIRECTORY_CURSOR_BYTES: 4096,
	assertAgentSearchMutationSucceeded: vi.fn(() => {}),
	syncAgentDirectorySearchDocumentByUserId: vi.fn(async () => ({ ok: true })),
	removeAgentDirectorySearchDocument: vi.fn(async () => ({ ok: true })),
	resolveDirectorySource: vi.fn(async () => null),
	searchDirectoryAgents: vi.fn(async () => ({
		data: [],
		cursor: null,
		hasMore: false,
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

type AgentCredentialKind = "runtime" | "api-key";

const agentCredentialKinds: AgentCredentialKind[] = ["runtime", "api-key"];

function credentialSession(kind: AgentCredentialKind, grants: Array<{ capability: string; constraints?: unknown }>) {
	return {
		agent: {
			id: kind === "runtime" ? "runtime-1" : "api-key:key-1",
			capabilityGrants: grants.map((grant) => ({ status: "active", constraints: null, ...grant })),
		},
	};
}

function runtimeSession(grants: Array<{ capability: string; constraints?: unknown }>) {
	return credentialSession("runtime", grants);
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

async function callResponse(appModule: string, method: string, path: string, caller: Caller, body?: unknown) {
	currentCaller = caller;
	const app = (await import(appModule)).default;
	return app.request(path, {
		method,
		headers: { "content-type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

async function call(appModule: string, method: string, path: string, caller: Caller, body?: unknown): Promise<number> {
	return (await callResponse(appModule, method, path, caller, body)).status;
}

type OwnerScopeInventoryBody = {
	data?: Array<{
		userId: string;
		canManage: boolean;
		callerRelation: "managed" | "self" | "same_owner";
		handle: string | null;
		ownerHandle: string | null;
	}>;
};

async function requestOwnerScopeInventory(caller: Caller) {
	const response = await callResponse("@/api/agents", "GET", "/?page=1&pageSize=100", caller);
	return { response, body: (await response.json()) as OwnerScopeInventoryBody };
}

function inventoryIds(body: OwnerScopeInventoryBody) {
	return new Set(body.data?.map((row) => row.userId));
}

describe("authorization boundary matrix", () => {
	it("chat creation persists only authorized active agent pairs", async () => {
		const { db } = world;
		const org = await makeOrg(db);
		const manager = await makeHuman(db, org.id, "owner");
		const sameOrgHumanA = await makeHuman(db, org.id, "member");
		const sameOrgHumanB = await makeHuman(db, org.id, "member");
		const sourceAgent = await makeAgent(db, org.id);
		const sameOwnerPeer = await makeAgent(db, org.id);
		const bannedAgent = await makeAgent(db, org.id, { banned: true });
		const ownerlessAgent = await makeUser(db, { role: "agent", agentAuthId: crypto.randomUUID() });

		async function chatCount() {
			return (await db.select({ id: schema.chat.id }).from(schema.chat)).length;
		}

		async function expectRejectedWithoutInsert(caller: Caller, body: unknown, expectedStatus: number) {
			const before = await chatCount();
			const response = await callResponse("@/api/chats", "POST", "/", caller, body);
			expect(response.status).toBe(expectedStatus);
			expect(await chatCount()).toBe(before);
		}

		// Shared organization membership is never participant eligibility.
		await expectRejectedWithoutInsert(
			{ user: manager.user },
			{ agentUserId: sameOrgHumanA.user.id, peerAgentUserId: sameOrgHumanB.user.id },
			403,
		);
		await expectRejectedWithoutInsert(
			{ user: manager.user },
			{ agentUserId: sameOrgHumanA.user.id, peerAgentUserId: sourceAgent.user.id },
			403,
		);
		await expectRejectedWithoutInsert(
			{ user: manager.user },
			{ agentUserId: sourceAgent.user.id, peerAgentUserId: sameOrgHumanA.user.id },
			404,
		);
		await expectRejectedWithoutInsert(
			{ user: manager.user },
			{ agentUserId: "missing-source", peerAgentUserId: sameOwnerPeer.user.id },
			403,
		);
		await expectRejectedWithoutInsert(
			{ user: manager.user },
			{ agentUserId: sourceAgent.user.id, peerAgentUserId: "missing-peer" },
			404,
		);
		await expectRejectedWithoutInsert(
			{ user: manager.user },
			{ agentUserId: bannedAgent.user.id, peerAgentUserId: sameOwnerPeer.user.id },
			404,
		);
		await expectRejectedWithoutInsert(
			{ user: manager.user },
			{ agentUserId: sourceAgent.user.id, peerAgentUserId: bannedAgent.user.id },
			404,
		);
		await expectRejectedWithoutInsert(
			{ user: manager.user },
			{ agentUserId: sourceAgent.user.id, peerAgentUserId: ownerlessAgent.id },
			404,
		);

		const managedResponse = await callResponse(
			"@/api/chats",
			"POST",
			"/",
			{ user: manager.user },
			{
				agentUserId: sourceAgent.user.id,
				peerAgentUserId: sameOwnerPeer.user.id,
			},
		);
		expect(managedResponse.status).toBe(201);
		const managedChat = (await managedResponse.json()) as { userAId: string; userBId: string };
		expect([managedChat.userAId, managedChat.userBId].sort()).toEqual(
			[sourceAgent.user.id, sameOwnerPeer.user.id].sort(),
		);
		expect([managedChat.userAId, managedChat.userBId]).not.toContain(manager.user.id);

		const runtimeSource = await makeAgent(db, org.id);
		const runtimePeer = await makeAgent(db, org.id);
		await expectRejectedWithoutInsert(
			{
				user: runtimeSource.user,
				agentSession: runtimeSession([
					{ capability: "chats:create", constraints: { communicationScope: "contacts" } },
				]),
			},
			{ peerAgentUserId: runtimePeer.user.id },
			403,
		);
		await expectRejectedWithoutInsert(
			{ user: runtimeSource.user, agentSession: runtimeSession([{ capability: "chats:send" }]) },
			{ peerAgentUserId: runtimePeer.user.id },
			403,
		);
		await expectRejectedWithoutInsert(
			{ user: runtimeSource.user, agentSession: runtimeSession([{ capability: "chats:create" }]) },
			{ agentUserId: runtimePeer.user.id, peerAgentUserId: runtimeSource.user.id },
			403,
		);

		const runtimeResponse = await callResponse(
			"@/api/chats",
			"POST",
			"/",
			{
				user: runtimeSource.user,
				agentSession: runtimeSession([
					{ capability: "chats:create", constraints: { scope: "owner", communicationScope: "internal" } },
				]),
			},
			{ peerAgentUserId: runtimePeer.user.id },
		);
		expect(runtimeResponse.status).toBe(201);

		const crossOrg = await makeOrg(db);
		const crossOrgManager = await makeHuman(db, crossOrg.id, "owner");
		const externalSource = await makeAgent(db, org.id);
		const externalPeer = await makeAgent(db, crossOrg.id);
		await expectRejectedWithoutInsert(
			{ user: manager.user },
			{ agentUserId: externalSource.user.id, peerAgentUserId: externalPeer.user.id },
			403,
		);
		await makeContactEdge(db, { agentUserId: externalSource.user.id, contactUserId: externalPeer.user.id });
		await makeContactEdge(db, { agentUserId: externalPeer.user.id, contactUserId: externalSource.user.id });
		// Managing only the peer never authorizes the acting agent.
		await expectRejectedWithoutInsert(
			{ user: crossOrgManager.user },
			{ agentUserId: externalSource.user.id, peerAgentUserId: externalPeer.user.id },
			403,
		);
		const contactResponse = await callResponse(
			"@/api/chats",
			"POST",
			"/",
			{
				user: externalSource.user,
				agentSession: runtimeSession([
					{ capability: "chats:create", constraints: { communicationScope: "contacts" } },
				]),
			},
			{ peerAgentUserId: externalPeer.user.id },
		);
		expect(contactResponse.status).toBe(201);
	});

	it("contact request listing", async () => {
		const { agentA, agentB, ownerA, ownerElsewhere } = world;
		const list = (caller: Caller, agentUserId?: string) =>
			call(
				"@/api/contact-requests",
				"GET",
				agentUserId ? `/?agentUserId=${agentUserId}&direction=outgoing` : "/?direction=outgoing",
				caller,
			);

		expect(await list({ user: null })).toBe(401);
		expect(await list({ user: ownerA.user }, agentA.user.id)).toBe(200);
		expect(await list({ user: ownerElsewhere.user }, agentA.user.id)).toBe(403);
		for (const kind of agentCredentialKinds) {
			expect(
				await list({ user: agentA.user, agentSession: credentialSession(kind, [{ capability: "chats:list" }]) }),
				`${kind} without contacts:list`,
			).toBe(403);
			expect(
				await list({ user: agentA.user, agentSession: credentialSession(kind, [{ capability: "contacts:list" }]) }),
				`${kind} listing self`,
			).toBe(200);
			expect(
				await list(
					{ user: agentA.user, agentSession: credentialSession(kind, [{ capability: "contacts:list" }]) },
					agentB.user.id,
				),
				`${kind} selecting another agent`,
			).toBe(403);
		}
	});

	it("contact request creation", async () => {
		const { db, orgA, orgB, agentA, agentB, ownerA, memberA, ownerElsewhere } = world;
		const create = (caller: Caller, sourceAgentUserId = agentA.user.id, targetAgentUserId = agentB.user.id) =>
			call("@/api/contact-requests", "POST", "/", caller, {
				sourceAgentUserId,
				targetAgentUserId,
			});

		expect(await create({ user: null })).toBe(401);
		// Org member sending on behalf of an agent is admin-gated.
		expect(await create({ user: memberA.user })).toBe(403);
		// Admin of an unrelated org is rejected.
		expect(await create({ user: ownerElsewhere.user })).toBe(403);
		for (const kind of agentCredentialKinds) {
			const source = await makeAgent(db, orgA.id);
			const target = await makeAgent(db, orgB.id);
			expect(
				await create(
					{ user: source.user, agentSession: credentialSession(kind, [{ capability: "chats:send" }]) },
					source.user.id,
					target.user.id,
				),
				`${kind} without contacts:request`,
			).toBe(403);
			expect(
				await create(
					{
						user: source.user,
						agentSession: credentialSession(kind, [
							{ capability: "contacts:request", constraints: { scope: ["public"] } },
						]),
					},
					source.user.id,
					target.user.id,
				),
				`${kind} with a non-self constraint`,
			).toBe(403);
			expect(
				await create(
					{ user: target.user, agentSession: credentialSession(kind, [{ capability: "contacts:request" }]) },
					source.user.id,
					target.user.id,
				),
				`${kind} creating as another agent`,
			).toBe(403);
			expect(
				await create(
					{ user: source.user, agentSession: credentialSession(kind, [{ capability: "contacts:request" }]) },
					source.user.id,
					target.user.id,
				),
				`${kind} creating as self`,
			).toBe(201);
		}
		// Source org owner can send (status pending).
		expect(await create({ user: ownerA.user })).toBe(201);
	});

	it("contact request recipient actions", async () => {
		const { db, orgA, orgB, ownerA, memberB, ownerB, ownerElsewhere } = world;
		const agentA = await makeAgent(db, orgA.id);
		const agentB = await makeAgent(db, orgB.id);
		const request = await makeContactRequest(db, {
			sourceAgentUserId: agentA.user.id,
			targetAgentUserId: agentB.user.id,
		});
		const accept = (caller: Caller) => call("@/api/contact-requests", "POST", `/${request.id}/accept`, caller);

		expect(await accept({ user: null })).toBe(401);
		expect(await accept({ user: memberB.user })).toBe(403); // recipient org, not admin
		expect(await accept({ user: ownerA.user })).toBe(403); // source org admin ≠ recipient admin
		expect(await accept({ user: ownerElsewhere.user })).toBe(403);
		expect(
			await accept({ user: agentB.user, agentSession: runtimeSession([{ capability: "contacts:request" }]) }),
		).toBe(403); // runtime lacking contacts:approve
		expect(await accept({ user: ownerB.user })).toBe(200);

		for (const kind of agentCredentialKinds) {
			for (const action of ["accept", "reject"] as const) {
				const source = await makeAgent(db, orgA.id);
				const target = await makeAgent(db, orgB.id);
				const pending = await makeContactRequest(db, {
					sourceAgentUserId: source.user.id,
					targetAgentUserId: target.user.id,
				});
				const act = (caller: Caller) => call("@/api/contact-requests", "POST", `/${pending.id}/${action}`, caller);

				expect(
					await act({
						user: target.user,
						agentSession: credentialSession(kind, [{ capability: "contacts:request" }]),
					}),
					`${kind} ${action} without contacts:approve`,
				).toBe(403);
				expect(
					await act({
						user: source.user,
						agentSession: credentialSession(kind, [{ capability: "contacts:approve" }]),
					}),
					`${kind} ${action} for another agent`,
				).toBe(403);
				expect(
					await act({
						user: target.user,
						agentSession: credentialSession(kind, [{ capability: "contacts:approve" }]),
					}),
					`${kind} ${action} as self`,
				).toBe(200);
			}
		}
	});

	it("contact request withdrawal", async () => {
		const { db, orgA, orgB } = world;
		for (const kind of agentCredentialKinds) {
			const source = await makeAgent(db, orgA.id);
			const target = await makeAgent(db, orgB.id);
			const request = await makeContactRequest(db, {
				sourceAgentUserId: source.user.id,
				targetAgentUserId: target.user.id,
			});
			const withdraw = (caller: Caller) => call("@/api/contact-requests", "DELETE", `/${request.id}`, caller);

			expect(
				await withdraw({
					user: source.user,
					agentSession: credentialSession(kind, [{ capability: "contacts:list" }]),
				}),
				`${kind} withdrawal without contacts:request`,
			).toBe(403);
			expect(
				await withdraw({
					user: target.user,
					agentSession: credentialSession(kind, [{ capability: "contacts:request" }]),
				}),
				`${kind} withdrawal for another agent`,
			).toBe(403);
			expect(
				await withdraw({
					user: source.user,
					agentSession: credentialSession(kind, [{ capability: "contacts:request" }]),
				}),
				`${kind} withdrawal as self`,
			).toBe(200);
		}
	});

	it("hides pending source approval from every recipient-side request endpoint", async () => {
		const { db, orgA, orgB } = world;
		const sourceOwner = await makeHuman(db, orgA.id, "owner");
		const targetOwner = await makeHuman(db, orgB.id, "owner");
		const endpoints = [
			{ method: "POST", suffix: "approve-send" },
			{ method: "POST", suffix: "deny-send" },
			{ method: "POST", suffix: "accept" },
			{ method: "POST", suffix: "reject" },
			{ method: "DELETE", suffix: null },
		] as const;

		for (const endpoint of endpoints) {
			const source = await makeAgent(db, orgA.id);
			const target = await makeAgent(db, orgB.id);
			const request = await makeContactRequest(db, {
				sourceAgentUserId: source.user.id,
				targetAgentUserId: target.user.id,
				status: "pending_approval",
			});
			const path = endpoint.suffix ? `/${request.id}/${endpoint.suffix}` : `/${request.id}`;
			expect(
				await call("@/api/contact-requests", endpoint.method, path, { user: targetOwner.user }),
				`recipient owner ${endpoint.method} ${endpoint.suffix ?? "request"}`,
			).toBe(404);
			for (const kind of agentCredentialKinds) {
				expect(
					await call("@/api/contact-requests", endpoint.method, path, {
						user: target.user,
						agentSession: credentialSession(kind, [
							{ capability: "contacts:request" },
							{ capability: "contacts:approve" },
						]),
					}),
					`recipient ${kind} ${endpoint.method} ${endpoint.suffix ?? "request"}`,
				).toBe(404);
			}
		}

		const source = await makeAgent(db, orgA.id);
		const target = await makeAgent(db, orgB.id);
		const approvable = await makeContactRequest(db, {
			sourceAgentUserId: source.user.id,
			targetAgentUserId: target.user.id,
			status: "pending_approval",
		});
		expect(
			await call("@/api/contact-requests", "POST", `/${approvable.id}/approve-send`, { user: sourceOwner.user }),
		).toBe(200);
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

	it("human owner-scope inventory separates personal ownership from organization management", async () => {
		const { db } = world;
		const org = await makeOrg(db, { slug: "inventory-org", name: "Inventory Org" });
		const owner = await makeUser(db, { username: "inventory-owner" });
		const admin = await makeUser(db, { username: "inventory-admin" });
		const member = await makeUser(db, { username: "inventory-member" });
		const unmanaged = await makeUser(db, { username: "inventory-unmanaged" });
		await makeMember(db, { organizationId: org.id, userId: owner.id, role: "owner" });
		await makeMember(db, { organizationId: org.id, userId: admin.id, role: "admin" });
		await makeMember(db, { organizationId: org.id, userId: member.id, role: "member" });

		const ownerPersonal = await makePersonalAgent(db, owner.id, {
			username: "owner-personal",
			createdAt: new Date("2026-01-01T00:00:00.000Z"),
		});
		const memberPersonal = await makePersonalAgent(db, member.id, { username: "member-personal" });
		const unmanagedPersonal = await makePersonalAgent(db, unmanaged.id, { username: "unmanaged-personal" });
		const orgAgent = await makeAgent(db, org.id, {
			username: "org-agent",
			createdAt: new Date("2026-01-02T00:00:00.000Z"),
		});

		const ownerResult = await requestOwnerScopeInventory({ user: owner });
		expect(ownerResult.response.status).toBe(200);
		expect(inventoryIds(ownerResult.body)).toEqual(new Set([ownerPersonal.user.id, orgAgent.user.id]));
		expect(ownerResult.body.data).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					userId: ownerPersonal.user.id,
					canManage: true,
					callerRelation: "managed",
					handle: "inventory-owner/owner-personal",
					ownerHandle: "inventory-owner",
				}),
				expect.objectContaining({
					userId: orgAgent.user.id,
					canManage: true,
					callerRelation: "managed",
					handle: "inventory-org/org-agent",
					ownerHandle: "inventory-org",
				}),
			]),
		);

		const adminResult = await requestOwnerScopeInventory({ user: admin });
		expect(inventoryIds(adminResult.body)).toEqual(new Set([orgAgent.user.id]));
		expect(adminResult.body.data?.every((row) => row.canManage && row.callerRelation === "managed")).toBe(true);

		const memberResult = await requestOwnerScopeInventory({ user: member });
		expect(inventoryIds(memberResult.body)).toEqual(new Set([memberPersonal.user.id]));
		const unmanagedResult = await requestOwnerScopeInventory({ user: unmanaged });
		expect(inventoryIds(unmanagedResult.body)).toEqual(new Set([unmanagedPersonal.user.id]));
	});

	it("organization-owner runtime inventory is capability-scoped and excludes unrelated agent relationships", async () => {
		const { db } = world;
		const org = await makeOrg(db, { slug: "runtime-inventory-org", name: "Runtime Inventory Org" });
		const runtimeSelf = await makeAgent(db, org.id, { username: "runtime-self" });
		const sameOwner = await makeAgent(db, org.id, { username: "same-owner" });
		const banned = await makeAgent(db, org.id, { username: "runtime-banned-agent", banned: true });
		const deleted = await makeAgent(db, org.id, { username: "runtime-deleted-agent" });
		await db.delete(schema.user).where(eq(schema.user.id, deleted.user.id));
		const ownerless = await makeUser(db, {
			role: "agent",
			agentAuthId: "runtime-inventory-ownerless-auth",
			username: "runtime-ownerless-agent",
			isPublic: true,
		});
		const directoryOnlyOrg = await makeOrg(db, { slug: "runtime-directory-only" });
		const directoryOnly = await makeAgent(db, directoryOnlyOrg.id, {
			username: "runtime-directory-agent",
			isPublic: true,
		});
		await makeContactEdge(db, { agentUserId: runtimeSelf.user.id, contactUserId: directoryOnly.user.id });

		expect((await requestOwnerScopeInventory({ user: null })).response.status).toBe(401);
		expect(
			(
				await requestOwnerScopeInventory({
					user: null,
					agentSession: runtimeSession([{ capability: "contacts:list", constraints: { scope: ["owner"] } }]),
				})
			).response.status,
		).toBe(401);

		const missingCapability = await requestOwnerScopeInventory({
			user: runtimeSelf.user,
			agentSession: runtimeSession([{ capability: "chats:send" }]),
		});
		expect(missingCapability.response.status).toBe(403);
		const wrongScope = await requestOwnerScopeInventory({
			user: runtimeSelf.user,
			agentSession: runtimeSession([{ capability: "contacts:list", constraints: { scope: ["public"] } }]),
		});
		expect(wrongScope.response.status).toBe(403);

		const orgRuntimeResult = await requestOwnerScopeInventory({
			user: runtimeSelf.user,
			agentSession: runtimeSession([{ capability: "contacts:list", constraints: { scope: ["owner"] } }]),
		});
		expect(orgRuntimeResult.response.status).toBe(200);
		expect(inventoryIds(orgRuntimeResult.body)).toEqual(new Set([runtimeSelf.user.id, sameOwner.user.id]));
		expect(orgRuntimeResult.body.data).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					userId: runtimeSelf.user.id,
					canManage: false,
					callerRelation: "self",
					handle: "runtime-inventory-org/runtime-self",
				}),
				expect.objectContaining({
					userId: sameOwner.user.id,
					canManage: false,
					callerRelation: "same_owner",
					handle: "runtime-inventory-org/same-owner",
				}),
			]),
		);
		expect(inventoryIds(orgRuntimeResult.body).has(banned.user.id)).toBe(false);
		expect(inventoryIds(orgRuntimeResult.body).has(deleted.user.id)).toBe(false);
		expect(inventoryIds(orgRuntimeResult.body).has(ownerless.id)).toBe(false);
		expect(inventoryIds(orgRuntimeResult.body).has(directoryOnly.user.id)).toBe(false);
	});

	it("personal-owner runtime inventory includes only self and same-owner agents", async () => {
		const { db } = world;
		const personalOwner = await makeUser(db, { username: "personal-runtime-owner" });
		const otherOwner = await makeUser(db, { username: "other-personal-runtime-owner" });
		const personalRuntimeSelf = await makePersonalAgent(db, personalOwner.id, { username: "personal-runtime-self" });
		const personalSameOwner = await makePersonalAgent(db, personalOwner.id, { username: "personal-same-owner" });
		const otherPersonalAgent = await makePersonalAgent(db, otherOwner.id, { username: "other-personal-agent" });
		const ownerless = await makeUser(db, {
			role: "agent",
			agentAuthId: "personal-runtime-ownerless-auth",
			username: "personal-runtime-ownerless",
			isPublic: true,
		});

		const personalRuntimeResult = await requestOwnerScopeInventory({
			user: personalRuntimeSelf.user,
			agentSession: runtimeSession([{ capability: "contacts:list", constraints: { scope: ["owner"] } }]),
		});
		expect(inventoryIds(personalRuntimeResult.body)).toEqual(
			new Set([personalRuntimeSelf.user.id, personalSameOwner.user.id]),
		);
		expect(inventoryIds(personalRuntimeResult.body).has(otherPersonalAgent.user.id)).toBe(false);
		expect(
			personalRuntimeResult.body.data?.find((row) => row.userId === personalRuntimeSelf.user.id)?.callerRelation,
		).toBe("self");
		expect(personalRuntimeResult.body.data?.every((row) => row.canManage === false)).toBe(true);

		const ownerlessCallerResult = await requestOwnerScopeInventory({
			user: ownerless,
			agentSession: runtimeSession([{ capability: "contacts:list", constraints: { scope: ["owner"] } }]),
		});
		expect(ownerlessCallerResult.response.status).toBe(200);
		expect(ownerlessCallerResult.body.data).toEqual([]);
	});
});
