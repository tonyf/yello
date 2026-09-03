import type { Visibility } from "@server/schemas/visibility";

export type VisibleResource = {
	userId: string;
	organizationId: string | null;
	visibility: Visibility;
};
export type VisibleAgent = VisibleResource & { id: string };

export type VisibilityContext = {
	connectionPairs: Set<string>;
	organizationIdsByUserId: Map<string, Set<string>>;
};

export function connectionKey(userAId: string, userBId: string): string {
	return userAId < userBId ? `${userAId}:${userBId}` : `${userBId}:${userAId}`;
}

function usersShareOrganization(context: VisibilityContext, userAId: string, userBId: string): boolean {
	const userAOrganizations = context.organizationIdsByUserId.get(userAId);
	const userBOrganizations = context.organizationIdsByUserId.get(userBId);
	if (!userAOrganizations || !userBOrganizations) return false;
	return [...userAOrganizations].some((organizationId) => userBOrganizations.has(organizationId));
}

export function canViewResource(context: VisibilityContext, viewerUserId: string, target: VisibleResource): boolean {
	if (viewerUserId === target.userId) return true;

	switch (target.visibility) {
		case "private":
			return false;
		case "organization":
			return target.organizationId
				? context.organizationIdsByUserId.get(viewerUserId)?.has(target.organizationId) === true &&
						context.organizationIdsByUserId.get(target.userId)?.has(target.organizationId) === true
				: false;
		case "public":
			return (
				context.connectionPairs.has(connectionKey(viewerUserId, target.userId)) ||
				usersShareOrganization(context, viewerUserId, target.userId)
			);
	}
}

export function canViewAgent(context: VisibilityContext, viewerUserId: string, target: VisibleAgent): boolean {
	return canViewResource(context, viewerUserId, target);
}

export function canAgentsInteract(context: VisibilityContext, agentA: VisibleAgent, agentB: VisibleAgent): boolean {
	if (agentA.userId === agentB.userId) return true;
	return canViewAgent(context, agentA.userId, agentB) && canViewAgent(context, agentB.userId, agentA);
}
