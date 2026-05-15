import type { AgentSession } from "@better-auth/agent-auth";
import { describe, expect, test } from "vitest";
import { capabilityGrantMatchesContext } from "@/lib/agent-capability-constraints";

type Grant = AgentSession["agent"]["capabilityGrants"][number];

function grant(overrides: Partial<Grant> = {}): Grant {
	return {
		capability: "chats:send",
		constraints: null,
		grantedBy: null,
		status: "active",
		...overrides,
	};
}

describe("capabilityGrantMatchesContext", () => {
	test("allows unconstrained active grants", () => {
		expect(capabilityGrantMatchesContext(grant())).toBe(true);
	});

	test("rejects inactive grants", () => {
		expect(capabilityGrantMatchesContext(grant({ status: "revoked" }))).toBe(false);
	});

	test("rejects expired grants", () => {
		expect(capabilityGrantMatchesContext(grant({ expiresAt: new Date("2020-01-01T00:00:00.000Z") }))).toBe(false);
	});

	test("allows future expiry values and rejects malformed expiry values", () => {
		expect(capabilityGrantMatchesContext(grant({ expiresAt: new Date("2999-01-01T00:00:00.000Z") }))).toBe(true);
		expect(capabilityGrantMatchesContext(grant({ expiresAt: "not-a-date" }))).toBe(false);
	});

	test("enforces teamIds against organization context", () => {
		const constrained = grant({ constraints: { teamIds: ["org-1"] } });

		expect(capabilityGrantMatchesContext(constrained, { organizationId: "org-1" })).toBe(true);
		expect(capabilityGrantMatchesContext(constrained, { teamId: "org-1" })).toBe(true);
		expect(capabilityGrantMatchesContext(constrained, { organizationId: "org-2" })).toBe(false);
		expect(capabilityGrantMatchesContext(constrained)).toBe(false);
	});

	test("enforces self and named scopes", () => {
		const selfOnly = grant({ constraints: { scope: "self" } });
		const orgOnly = grant({ constraints: { scope: "organization" } });
		const scoped = grant({ constraints: { scope: ["organization", "contacts"] } });

		expect(capabilityGrantMatchesContext(selfOnly, { agentUserId: "agent-1", targetUserId: "agent-1" })).toBe(true);
		expect(capabilityGrantMatchesContext(selfOnly, { isSelf: true })).toBe(true);
		expect(capabilityGrantMatchesContext(selfOnly, { agentUserId: "agent-1", targetUserId: "agent-2" })).toBe(false);
		expect(capabilityGrantMatchesContext(orgOnly, { scope: "organization" })).toBe(true);
		expect(capabilityGrantMatchesContext(orgOnly, { scope: "contacts" })).toBe(false);
		expect(capabilityGrantMatchesContext(scoped, { scope: "contacts" })).toBe(true);
		expect(capabilityGrantMatchesContext(scoped, { scope: "self" })).toBe(false);
		expect(capabilityGrantMatchesContext(scoped)).toBe(false);
	});

	test("enforces communicationScope", () => {
		const contactsOnly = grant({ constraints: { communicationScope: "contacts" } });
		const constrained = grant({ constraints: { communicationScope: ["organization", "contacts"] } });

		expect(capabilityGrantMatchesContext(contactsOnly, { communicationScope: "contacts" })).toBe(true);
		expect(capabilityGrantMatchesContext(contactsOnly, { communicationScope: "organization" })).toBe(false);
		expect(capabilityGrantMatchesContext(constrained, { communicationScope: "organization" })).toBe(true);
		expect(capabilityGrantMatchesContext(contactsOnly)).toBe(false);
	});

	test("enforces grantableCapabilities as a subset", () => {
		const constrained = grant({
			constraints: { grantableCapabilities: ["profile:read", "chats:read"] },
		});

		expect(
			capabilityGrantMatchesContext(constrained, {
				grantableCapabilities: ["profile:read", "chats:read"],
			}),
		).toBe(true);
		expect(
			capabilityGrantMatchesContext(constrained, {
				grantableCapabilities: ["profile:read", "chats:send"],
			}),
		).toBe(false);
		expect(capabilityGrantMatchesContext(constrained, { grantableCapabilities: [] })).toBe(true);
		expect(capabilityGrantMatchesContext(constrained)).toBe(false);
	});

	test("rejects malformed constraints instead of treating them as unconstrained", () => {
		expect(capabilityGrantMatchesContext(grant({ constraints: "bad" }))).toBe(false);
		expect(capabilityGrantMatchesContext(grant({ constraints: ["bad"] }))).toBe(false);
		expect(capabilityGrantMatchesContext(grant({ constraints: { teamIds: "org-1" } }))).toBe(false);
		expect(capabilityGrantMatchesContext(grant({ constraints: { scope: [1] } }))).toBe(false);
		expect(capabilityGrantMatchesContext(grant({ constraints: { communicationScope: [1] } }))).toBe(false);
		expect(capabilityGrantMatchesContext(grant({ constraints: { grantableCapabilities: [1] } }))).toBe(false);
	});
});
