import { beforeEach, describe, expect, test, vi } from "vitest";

type DbResult = unknown[];

let dbResults: DbResult[] = [];
let dbResultIndex = 0;

function pushDbResult(...results: DbResult[]) {
	dbResults.push(...results);
}

function nextDbResult(): DbResult {
	const result = dbResults[dbResultIndex] ?? [];
	dbResultIndex++;
	return result;
}

function createChainableMock(): Record<string, unknown> {
	const handler: ProxyHandler<() => unknown> = {
		get(_target, prop) {
			if (prop === "then") {
				const result = nextDbResult();
				return (resolve: (v: unknown) => void) => resolve(result);
			}
			return new Proxy(() => {}, handler);
		},
		apply() {
			return new Proxy(() => {}, handler);
		},
	};
	return new Proxy(() => {}, handler) as unknown as Record<string, unknown>;
}

const mockDb = {
	select: (...args: unknown[]) =>
		(createChainableMock() as Record<string, (...a: unknown[]) => unknown>).select(...args),
};

vi.mock("@/db", () => ({ db: mockDb }));

vi.mock("@/db/schema", () => {
	const makeTable = (name: string, cols: string[]) => {
		const table: Record<string, unknown> = { _name: name };
		for (const col of cols) table[col] = { _col: `${name}.${col}` };
		return table;
	};
	return {
		agentOwnership: makeTable("agentOwnership", ["agentUserId", "ownerType", "ownerUserId", "ownerOrgId"]),
		user: makeTable("user", ["id", "name", "email", "username", "image"]),
		organization: makeTable("organization", ["id", "name", "slug", "logo", "metadata"]),
		team: makeTable("team", ["id", "name", "organizationId"]),
		member: makeTable("member", ["id", "organizationId", "userId", "role"]),
	};
});

vi.mock("drizzle-orm", () => ({
	eq: (...args: unknown[]) => ({ _op: "eq", args }),
	and: (...args: unknown[]) => ({ _op: "and", args }),
	inArray: (...args: unknown[]) => ({ _op: "inArray", args }),
}));

const {
	canManageAgent,
	canReadAgent,
	getOwnerHandle,
	getUserScopes,
	listManagedAgentUserIds,
	listReadableAgentUserIds,
	resolveAgentOwner,
	resolveAgentOwnerDirectory,
	resolveAgentOwnersMap,
} = await import("@/lib/agent-ownership");

describe("agent ownership helpers", () => {
	beforeEach(() => {
		dbResults = [];
		dbResultIndex = 0;
	});

	test("canManageAgent allows personal owners and org admins only", async () => {
		pushDbResult(
			[{ ownerType: "user", ownerUserId: "caller-1", ownerOrgId: null }],
			[{ ownerType: "organization", ownerUserId: null, ownerOrgId: "org-1" }],
			[{ role: "member,admin" }],
			[{ ownerType: "user", ownerUserId: "other-user", ownerOrgId: null }],
			[{ ownerType: "organization", ownerUserId: null, ownerOrgId: "org-2" }],
			[{ role: "member" }],
		);

		await expect(canManageAgent("caller-1", "personal-agent")).resolves.toBe(true);
		await expect(canManageAgent("caller-1", "org-agent")).resolves.toBe(true);
		await expect(canManageAgent("caller-1", "other-agent")).resolves.toBe(false);
		await expect(canManageAgent("caller-1", "member-agent")).resolves.toBe(false);
	});

	test("listManagedAgentUserIds merges personal and org-managed agents", async () => {
		pushDbResult(
			[{ agentUserId: "personal-agent" }, { agentUserId: "shared-agent" }],
			[
				{ organizationId: "org-1", role: "owner" },
				{ organizationId: "org-2", role: "member" },
				{ organizationId: "org-3", role: "member,admin" },
			],
			[{ agentUserId: "org-agent" }, { agentUserId: "shared-agent" }],
		);

		await expect(listManagedAgentUserIds("caller-1")).resolves.toEqual([
			"personal-agent",
			"shared-agent",
			"org-agent",
		]);
	});

	test("canReadAgent allows ordinary organization members without granting management", async () => {
		pushDbResult(
			[{ ownerType: "organization", ownerUserId: null, ownerOrgId: "org-1" }],
			[{ id: "membership-1" }],
			[{ ownerType: "user", ownerUserId: "other-user", ownerOrgId: null }],
		);

		await expect(canReadAgent("member-1", "org-agent")).resolves.toBe(true);
		await expect(canReadAgent("member-1", "personal-agent")).resolves.toBe(false);
	});

	test("listReadableAgentUserIds includes agents from every member organization", async () => {
		pushDbResult(
			[{ agentUserId: "personal-agent" }],
			[{ organizationId: "org-1" }, { organizationId: "org-2" }],
			[{ agentUserId: "org-agent-1" }, { agentUserId: "org-agent-2" }],
		);

		await expect(listReadableAgentUserIds("member-1")).resolves.toEqual([
			"personal-agent",
			"org-agent-1",
			"org-agent-2",
		]);
	});

	test("getUserScopes returns personal first and excludes dissolved organizations", async () => {
		pushDbResult(
			[
				{ id: "org-1", slug: "acme", name: "Acme", logo: "acme.png", metadata: null, role: "member" },
				{
					id: "org-2",
					slug: "legacy-wrapper",
					name: "Legacy Wrapper",
					logo: null,
					metadata: JSON.stringify({ dissolved: true }),
					role: "owner",
				},
				{ id: "org-3", slug: "labs", name: "Labs", logo: null, metadata: null, role: "member,admin" },
			],
			[
				{ id: "team-1", name: "Research", organizationId: "org-1" },
				{ id: "team-2", name: "Ops", organizationId: "org-3" },
			],
		);

		await expect(getUserScopes("caller-1")).resolves.toEqual([
			{ type: "personal" },
			{
				type: "organization",
				id: "org-1",
				slug: "acme",
				name: "Acme",
				logo: "acme.png",
				role: "member",
				teams: [{ id: "team-1", name: "Research" }],
			},
			{
				type: "organization",
				id: "org-3",
				slug: "labs",
				name: "Labs",
				logo: null,
				role: "member,admin",
				teams: [{ id: "team-2", name: "Ops" }],
			},
		]);
	});

	test("resolveAgentOwner returns user and organization owners", async () => {
		pushDbResult(
			[
				{
					ownerType: "user",
					userId: "user-1",
					userName: "Ada",
					userUsername: "ada",
					userImage: "ada.png",
					organizationId: null,
				},
			],
			[
				{
					ownerType: "organization",
					userId: null,
					organizationId: "org-1",
					organizationName: "Acme",
					organizationSlug: "acme",
					organizationLogo: "acme.png",
				},
			],
		);

		await expect(resolveAgentOwner("user-agent")).resolves.toEqual({
			type: "user",
			userId: "user-1",
			name: "Ada",
			username: "ada",
			image: "ada.png",
		});
		await expect(resolveAgentOwner("org-agent")).resolves.toEqual({
			type: "organization",
			organizationId: "org-1",
			name: "Acme",
			slug: "acme",
			logo: "acme.png",
		});
	});

	test("resolveAgentOwnersMap batches owner detail lookups", async () => {
		pushDbResult(
			[
				{ agentUserId: "agent-1", ownerType: "user", ownerUserId: "user-1", ownerOrgId: null },
				{ agentUserId: "agent-2", ownerType: "organization", ownerUserId: null, ownerOrgId: "org-1" },
			],
			[{ userId: "user-1", name: "Ada", username: "ada", image: null }],
			[{ organizationId: "org-1", name: "Acme", slug: "acme", logo: "acme.png" }],
		);

		await expect(resolveAgentOwnersMap(["agent-1", "agent-2", "agent-2"])).resolves.toEqual({
			"agent-1": { type: "user", userId: "user-1", name: "Ada", username: "ada", image: null },
			"agent-2": {
				type: "organization",
				organizationId: "org-1",
				name: "Acme",
				slug: "acme",
				logo: "acme.png",
			},
		});
	});

	test("resolveAgentOwnerDirectory returns owners plus the legacy owner card shape", async () => {
		pushDbResult(
			[
				{ agentUserId: "agent-1", ownerType: "user", ownerUserId: "user-1", ownerOrgId: null },
				{ agentUserId: "agent-2", ownerType: "organization", ownerUserId: null, ownerOrgId: "org-1" },
			],
			[{ userId: "user-1", name: "Ada", username: "ada", email: "ada@example.test", image: "ada.png" }],
			[{ organizationId: "org-1", name: "Acme", slug: "acme", logo: "acme.png" }],
		);

		await expect(resolveAgentOwnerDirectory(["agent-1", "agent-2"])).resolves.toEqual({
			owners: {
				"agent-1": { type: "user", userId: "user-1", name: "Ada", username: "ada", image: "ada.png" },
				"agent-2": { type: "organization", organizationId: "org-1", name: "Acme", slug: "acme", logo: "acme.png" },
			},
			cards: {
				"agent-1": { name: "Ada", email: "ada@example.test", image: "ada.png" },
				"agent-2": { name: "Acme", email: "", image: "acme.png" },
			},
		});
	});

	test("getOwnerHandle returns the user username or org slug", () => {
		expect(getOwnerHandle({ type: "user", userId: "user-1", name: "Ada", username: "ada", image: null })).toBe("ada");
		expect(
			getOwnerHandle({
				type: "organization",
				organizationId: "org-1",
				name: "Acme",
				slug: "acme",
				logo: null,
			}),
		).toBe("acme");
	});
});
