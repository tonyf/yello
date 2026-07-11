import { describe, expect, test } from "vitest";
import { organizationRoles } from "@/lib/organization-access";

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
