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

vi.mock("@server/db", () => ({ db: mockDb }));

const {
	canonicalizeOrganizationRoles,
	canAssignOrganizationRoles,
	canCreateOrResendInvitation,
	canCancelInvitation,
	canManageInvitationRole,
	hasOrgRole,
	normalizeOrganizationRoles,
	requireHumanUser,
	requireOrgAdmin,
	requireOrgMember,
} = await import("@server/features/auth/authorization");

describe("authorization helpers", () => {
	beforeEach(() => {
		dbResults = [];
		dbResultIndex = 0;
	});

	test("requireHumanUser returns the matching membership", async () => {
		pushDbResult([{ role: "admin" }], [{ role: "agent" }], []);

		await expect(requireHumanUser("user-1", "org-1")).resolves.toEqual({ role: "admin" });
		await expect(requireHumanUser("agent-1", "org-1")).resolves.toEqual({ role: "agent" });
		await expect(requireHumanUser("missing", "org-1")).resolves.toBeNull();
	});

	test("requireOrgAdmin returns owner and admin memberships only", async () => {
		pushDbResult(
			[{ id: "member-owner", role: "owner" }],
			[{ id: "member-composite", role: "member,admin" }],
			[{ id: "member-user", role: "member" }],
			[],
		);

		await expect(requireOrgAdmin("owner-1", "org-1")).resolves.toEqual({ id: "member-owner", role: "owner" });
		await expect(requireOrgAdmin("admin-1", "org-1")).resolves.toEqual({
			id: "member-composite",
			role: "member,admin",
		});
		await expect(requireOrgAdmin("user-1", "org-1")).resolves.toBeNull();
		await expect(requireOrgAdmin("missing", "org-1")).resolves.toBeNull();
	});

	test("normalizes composite organization roles", () => {
		expect(hasOrgRole("member, owner", "owner")).toBe(true);
		expect(hasOrgRole("member,admin", "admin")).toBe(true);
		expect(hasOrgRole("member", "owner")).toBe(false);
		expect(normalizeOrganizationRoles([" admin ", "member, owner"])).toEqual(["admin", "member", "owner"]);
		expect(canonicalizeOrganizationRoles([" admin ", "member, owner"])).toBe("admin,member,owner");
		expect(hasOrgRole("coowner,owner-support", "owner")).toBe(false);
	});

	test("requires an existing owner for every exact owner role representation", async () => {
		for (const requestedRole of ["owner", "admin, owner", "owner,admin", ["admin", " owner "]]) {
			pushDbResult([{ role: "admin" }], [{ role: "member" }], [{ role: "member, owner" }]);
			await expect(canAssignOrganizationRoles("admin-1", "org-1", requestedRole)).resolves.toBe(false);
			await expect(canAssignOrganizationRoles("member-1", "org-1", requestedRole)).resolves.toBe(false);
			await expect(canAssignOrganizationRoles("owner-1", "org-1", requestedRole)).resolves.toBe(true);
		}

		await expect(canAssignOrganizationRoles("admin-1", "org-1", "owner-support,admin")).resolves.toBe(true);
	});

	test("requires an owner to manage invitations containing the owner role", async () => {
		pushDbResult([{ role: "admin" }], [{ role: "member,owner" }]);

		await expect(canManageInvitationRole("admin-1", "org-1", "owner,admin")).resolves.toBe(false);
		await expect(canManageInvitationRole("owner-1", "org-1", "member,owner")).resolves.toBe(true);
		await expect(canManageInvitationRole("admin-1", "org-1", "admin")).resolves.toBe(true);
	});

	test("uses the stored invitation role when authorizing a resend", async () => {
		pushDbResult([{ role: "owner,admin" }], [{ role: "admin" }], [{ role: "owner" }], [{ role: "member,owner" }]);

		await expect(
			canCreateOrResendInvitation({
				userId: "admin-1",
				organizationId: "org-1",
				email: "OWNER@EXAMPLE.COM",
				requestedRole: "member",
				resend: true,
			}),
		).resolves.toBe(false);
		await expect(
			canCreateOrResendInvitation({
				userId: "owner-1",
				organizationId: "org-1",
				email: "owner@example.com",
				requestedRole: "member",
				resend: true,
			}),
		).resolves.toBe(true);
	});

	test("uses the stored invitation role when authorizing cancellation", async () => {
		pushDbResult(
			[{ organizationId: "org-1", role: "admin,owner" }],
			[{ role: "admin" }],
			[{ organizationId: "org-1", role: "member" }],
		);

		await expect(canCancelInvitation("admin-1", "invite-owner")).resolves.toBe(false);
		await expect(canCancelInvitation("admin-1", "invite-member")).resolves.toBe(true);
	});

	test("requireOrgMember returns any membership", async () => {
		pushDbResult([{ id: "member-1" }], []);

		await expect(requireOrgMember("user-1", "org-1")).resolves.toEqual({ id: "member-1" });
		await expect(requireOrgMember("missing", "org-1")).resolves.toBeNull();
	});
});
