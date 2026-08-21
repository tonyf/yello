import { describe, expect, test } from "bun:test";
import type { OrganizationTeam, UserScope } from "@yellobook/core";
import { assertCanInviteOrganizationRole, organizationScopeHasOwnerRole, resolveOrganizationScope } from "./helpers";

const teams: OrganizationTeam[] = [
	{ id: "team-1", name: "Platform", organizationId: "org-1" },
	{ id: "team-2", name: "Research", organizationId: "org-1" },
];

const scopes: UserScope[] = [
	{ type: "personal" },
	{
		type: "organization",
		id: "org-1",
		slug: "acme",
		name: "Acme",
		logo: null,
		role: "admin",
		canManage: true,
		teams,
	},
];

describe("organization command helpers", () => {
	test("resolves organization slugs from user scope rows", () => {
		expect(resolveOrganizationScope(scopes, "ACME")).toMatchObject({
			id: "org-1",
			slug: "acme",
			role: "admin",
		});
	});

	test("errors cleanly for non-member organization slugs", () => {
		expect(() => resolveOrganizationScope(scopes, "other")).toThrow('Organization "other" is not in your scopes.');
	});

	test("recognizes exact owner roles, including comma-separated and whitespace-padded roles", () => {
		const organization = resolveOrganizationScope(scopes, "acme");

		expect(organizationScopeHasOwnerRole({ ...organization, role: "owner" })).toBe(true);
		expect(organizationScopeHasOwnerRole({ ...organization, role: "owner,admin" })).toBe(true);
		expect(organizationScopeHasOwnerRole({ ...organization, role: " admin, owner " })).toBe(true);
		expect(organizationScopeHasOwnerRole({ ...organization, role: "admin" })).toBe(false);
		expect(organizationScopeHasOwnerRole({ ...organization, role: "coowner" })).toBe(false);
	});

	test("allows owner invitations only from owner scopes without changing member or admin invitations", () => {
		const organization = resolveOrganizationScope(scopes, "acme");
		const ownerOrganization = { ...organization, role: "owner,admin" };

		expect(() => assertCanInviteOrganizationRole(ownerOrganization, "owner")).not.toThrow();
		expect(() => assertCanInviteOrganizationRole(organization, "owner")).toThrow(
			"Only organization owners can invite another owner.",
		);
		expect(() => assertCanInviteOrganizationRole(organization, "member")).not.toThrow();
		expect(() => assertCanInviteOrganizationRole(organization, "admin")).not.toThrow();
	});
});
