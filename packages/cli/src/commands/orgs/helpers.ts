import type { OrganizationInvitationRole, UserScope } from "@yellobook/core";

export type OrganizationScope = Extract<UserScope, { type: "organization" }>;

export function isOrganizationScope(scope: UserScope): scope is OrganizationScope {
	return scope.type === "organization";
}

export function getOrganizationScopes(scopes: UserScope[]): OrganizationScope[] {
	return scopes.filter(isOrganizationScope);
}

export function resolveOrganizationScope(scopes: UserScope[], slug: string): OrganizationScope {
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

export function organizationTeamsCount(scope: OrganizationScope): number {
	return scope.teams?.length ?? 0;
}
