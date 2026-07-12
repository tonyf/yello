import type { OrganizationInvitationRole, OrganizationTeam, UserScope, UserScopesResponse } from "@yellobook/core";

export type OrganizationScope = Extract<UserScope, { type: "organization" }>;

export function isOrganizationScope(scope: UserScope): scope is OrganizationScope {
	return scope.type === "organization";
}

export function getOrganizationScopes(scopes: UserScopesResponse | UserScope[]): OrganizationScope[] {
	const rows = Array.isArray(scopes) ? scopes : scopes.scopes;
	return rows.filter(isOrganizationScope);
}

export function resolveOrganizationScope(scopes: UserScopesResponse | UserScope[], slug: string): OrganizationScope {
	const normalizedSlug = slug.trim().toLowerCase();
	const scope = getOrganizationScopes(scopes).find((candidate) => candidate.slug.toLowerCase() === normalizedSlug);
	if (!scope) throw new Error(`Organization "${slug}" is not in your scopes.`);
	return scope;
}

export function organizationScopeHasOwnerRole(scope: OrganizationScope): boolean {
	return scope.role
		.split(",")
		.map((role) => role.trim())
		.includes("owner");
}

export function assertCanInviteOrganizationRole(scope: OrganizationScope, role: OrganizationInvitationRole): void {
	if (role === "owner" && !organizationScopeHasOwnerRole(scope)) {
		throw new Error("Only organization owners can invite another owner.");
	}
}

export function resolveOrganizationTeam(teams: OrganizationTeam[], query: string): OrganizationTeam {
	const trimmedQuery = query.trim();
	const normalizedQuery = trimmedQuery.toLowerCase();
	const byId = teams.find((team) => team.id === trimmedQuery);
	if (byId) return byId;

	const byName = teams.filter((team) => team.name.toLowerCase() === normalizedQuery);
	if (byName.length === 1) {
		const team = byName[0];
		if (team) return team;
	}
	if (byName.length > 1) {
		throw new Error(`Team name "${query}" is ambiguous. Use a team ID instead.`);
	}
	throw new Error(`Team "${query}" not found in this organization.`);
}

export function organizationTeamsCount(scope: OrganizationScope): number {
	return scope.teams?.length ?? 0;
}
