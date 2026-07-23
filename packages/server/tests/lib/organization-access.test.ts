import { canUserCreateOrganization, organizationRoles } from "@server/features/auth/organization-access";
import { describe, expect, test } from "vitest";

describe("organization creation", () => {
	test("allows human users and rejects agent identities", () => {
		expect(canUserCreateOrganization({ id: "human-1", role: "user" })).toBe(true);
		expect(canUserCreateOrganization({ id: "human-2", role: null })).toBe(true);
		expect(canUserCreateOrganization({ id: "agent-1", role: "agent" })).toBe(false);
	});
});

describe("organization API key access", () => {
	test("owners and admins can manage enrollment keys", () => {
		for (const role of [organizationRoles.owner, organizationRoles.admin]) {
			expect(role.authorize({ apiKey: ["create", "read", "update", "delete"] }).success).toBe(true);
		}
	});

	test("members and legacy agent members cannot manage enrollment keys", () => {
		for (const role of [organizationRoles.member, organizationRoles.agent]) {
			expect(role.authorize({ apiKey: ["read"] }).success).toBe(false);
		}
	});
});
