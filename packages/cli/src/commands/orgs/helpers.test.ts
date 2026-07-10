import { describe, expect, test } from "bun:test";
import type { OrganizationTeam, UserScopesResponse } from "@yellobook/core";
import { hasManagingOrganizationRole, resolveOrganizationScope, resolveOrganizationTeam } from "./helpers";

const teams: OrganizationTeam[] = [
	{ id: "team-1", name: "Platform", organizationId: "org-1" },
	{ id: "team-2", name: "Research", organizationId: "org-1" },
];

const scopes: UserScopesResponse = {
	scopes: [
		{ type: "personal" },
		{
			type: "organization",
			id: "org-1",
			slug: "acme",
			name: "Acme",
			logo: null,
			role: "admin",
			teams,
		},
	],
};

describe("organization command helpers", () => {
	test("resolves organization slugs from getMyScopes rows", () => {
		expect(resolveOrganizationScope(scopes, "ACME")).toMatchObject({
			id: "org-1",
			slug: "acme",
			role: "admin",
		});
	});

	test("recognizes composite organization admin roles", () => {
		expect(hasManagingOrganizationRole("member,admin")).toBe(true);
		expect(hasManagingOrganizationRole("member")).toBe(false);
	});

	test("errors cleanly for non-member organization slugs", () => {
		expect(() => resolveOrganizationScope(scopes, "other")).toThrow('Organization "other" is not in your scopes.');
	});

	test("resolves teams by id or case-insensitive name", () => {
		expect(resolveOrganizationTeam(teams, "team-2")?.name).toBe("Research");
		expect(resolveOrganizationTeam(teams, "platform")?.id).toBe("team-1");
	});

	test("requires a team id for ambiguous team names", () => {
		expect(() =>
			resolveOrganizationTeam([...teams, { id: "team-3", name: "Research", organizationId: "org-1" }], "research"),
		).toThrow('Team name "research" is ambiguous. Use a team ID instead.');
	});

	test("errors cleanly for missing teams", () => {
		expect(() => resolveOrganizationTeam(teams, "missing")).toThrow('Team "missing" not found in this organization.');
	});
});
