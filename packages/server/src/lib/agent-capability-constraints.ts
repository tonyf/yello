import type { AgentSession } from "@better-auth/agent-auth";

type Grant = AgentSession["agent"]["capabilityGrants"][number];

export type CapabilityConstraintContext = {
	organizationId?: string | null;
	teamId?: string | null;
	scope?: string | null;
	communicationScope?: string | null;
	grantableCapabilities?: string[];
	agentUserId?: string | null;
	targetUserId?: string | null;
	isSelf?: boolean;
};

type CapabilityConstraints = {
	teamIds?: string[];
	scope?: string | string[];
	communicationScope?: string | string[];
	grantableCapabilities?: string[];
};

export function capabilityGrantMatchesContext(grant: Grant, context: CapabilityConstraintContext = {}) {
	if (grant.status !== "active") return false;

	const constraints = normalizeConstraints(grant.constraints);
	if (!constraints) return true;

	if (!matchesTeamConstraint(constraints, context)) return false;
	if (!matchesScopeConstraint(constraints, context)) return false;
	if (!matchesCommunicationScopeConstraint(constraints, context)) return false;
	if (!matchesGrantableCapabilitiesConstraint(constraints, context)) return false;

	return true;
}

function normalizeConstraints(value: Grant["constraints"]): CapabilityConstraints | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return null;
	}

	const input = value as Record<string, unknown>;
	return {
		...(stringArray(input.teamIds) ? { teamIds: stringArray(input.teamIds) } : {}),
		...(stringOrStringArray(input.scope) ? { scope: stringOrStringArray(input.scope) } : {}),
		...(stringOrStringArray(input.communicationScope)
			? { communicationScope: stringOrStringArray(input.communicationScope) }
			: {}),
		...(stringArray(input.grantableCapabilities)
			? { grantableCapabilities: stringArray(input.grantableCapabilities) }
			: {}),
	};
}

function matchesTeamConstraint(constraints: CapabilityConstraints, context: CapabilityConstraintContext) {
	if (!constraints.teamIds || constraints.teamIds.length === 0) return true;
	const targetTeamId = context.teamId ?? context.organizationId;
	return !!targetTeamId && constraints.teamIds.includes(targetTeamId);
}

function matchesScopeConstraint(constraints: CapabilityConstraints, context: CapabilityConstraintContext) {
	if (!constraints.scope) return true;

	const allowed = toArray(constraints.scope);
	if (allowed.includes("self")) {
		const isSelf =
			context.isSelf === true ||
			(!!context.agentUserId && !!context.targetUserId && context.agentUserId === context.targetUserId);
		if (isSelf) return true;
	}

	if (!context.scope) return false;
	return allowed.includes(context.scope);
}

function matchesCommunicationScopeConstraint(constraints: CapabilityConstraints, context: CapabilityConstraintContext) {
	if (!constraints.communicationScope) return true;
	if (!context.communicationScope) return false;
	return toArray(constraints.communicationScope).includes(context.communicationScope);
}

function matchesGrantableCapabilitiesConstraint(
	constraints: CapabilityConstraints,
	context: CapabilityConstraintContext,
) {
	if (!constraints.grantableCapabilities) return true;
	if (!context.grantableCapabilities) return false;
	return context.grantableCapabilities.every((capability) => constraints.grantableCapabilities?.includes(capability));
}

function stringArray(value: unknown) {
	if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
		return null;
	}
	return value as string[];
}

function stringOrStringArray(value: unknown) {
	if (typeof value === "string") return value;
	return stringArray(value);
}

function toArray(value: string | string[]) {
	return Array.isArray(value) ? value : [value];
}
