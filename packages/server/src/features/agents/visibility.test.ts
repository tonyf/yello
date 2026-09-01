import { describe, expect, test } from "vitest";
import { canAgentsInteract, canViewAgent, type VisibilityContext, type VisibleAgent } from "./visibility";

const ownerId = "00000000-0000-4000-8000-000000000001";
const viewerId = "00000000-0000-4000-8000-000000000002";
const organizationId = "00000000-0000-4000-8000-000000000003";

function agent(overrides: Partial<VisibleAgent> = {}): VisibleAgent {
	return {
		id: crypto.randomUUID(),
		userId: ownerId,
		organizationId,
		visibility: "private",
		...overrides,
	};
}

function context({
	connected = false,
	viewerOrganizations = [],
	ownerOrganizations = [],
}: {
	connected?: boolean;
	viewerOrganizations?: string[];
	ownerOrganizations?: string[];
} = {}): VisibilityContext {
	return {
		connectionPairs: new Set(connected ? [`${ownerId}:${viewerId}`] : []),
		organizationIdsByUserId: new Map([
			[viewerId, new Set(viewerOrganizations)],
			[ownerId, new Set(ownerOrganizations)],
		]),
	};
}

describe("agent visibility", () => {
	test("lets the owner and sibling agents view private agents", () => {
		expect(canViewAgent(context(), ownerId, agent())).toBe(true);
	});

	test("keeps private agents hidden from other owners", () => {
		expect(canViewAgent(context(), viewerId, agent())).toBe(false);
	});

	test("restricts organization agents to their selected organization", () => {
		const target = agent({ visibility: "organization" });

		expect(
			canViewAgent(
				context({ viewerOrganizations: [organizationId], ownerOrganizations: [organizationId] }),
				viewerId,
				target,
			),
		).toBe(true);
		expect(canViewAgent(context({ ownerOrganizations: [organizationId] }), viewerId, target)).toBe(false);
	});

	test("uses the owner's complete connection network for public agents", () => {
		expect(canViewAgent(context({ connected: true }), viewerId, agent({ visibility: "public" }))).toBe(true);
		expect(
			canViewAgent(
				context({ viewerOrganizations: [organizationId], ownerOrganizations: [organizationId] }),
				viewerId,
				agent({ visibility: "public" }),
			),
		).toBe(true);
	});

	test("requires cross-owner agents to be mutually visible", () => {
		const first = agent({ visibility: "public" });
		const second = agent({ userId: viewerId, visibility: "private" });

		expect(canAgentsInteract(context({ connected: true }), first, second)).toBe(false);
	});
});
