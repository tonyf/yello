import { db } from "@server/db";
import { canViewResource } from "@server/features/agents/visibility";
import { loadVisibilityContext } from "@server/features/agents/visibility-context";
import { logger, serializeError } from "@server/infra/logger";

/**
 * Returns whether the caller may read presence for every requested agent.
 *
 * Humans may read presence for agents they own.
 *
 * Agents may read presence for:
 * - themselves
 * - agents owned by the same user
 * - external agents visible through their configured audience
 *
 * The entire requested ID set must be visible. Missing or inaccessible
 * agents cause the request to fail rather than being filtered out.
 */
export async function canReadPresence(
	userId: string,
	agentId: string | null,
	agentIds: string[],
	_activeOrganizationId?: string | null,
): Promise<boolean> {
	const requestedIds = [...new Set(agentIds)];

	if (requestedIds.length === 0) {
		return true;
	}

	// Humans may only read agents they own.
	if (!agentId) {
		const ownedAgents = await db.query.agentProfile.findMany({
			where: {
				id: { in: requestedIds },
				userId: { eq: userId },
			},
			columns: {
				id: true,
			},
		});

		return ownedAgents.length === requestedIds.length;
	}

	// The calling agent can always read itself.
	const otherIds = requestedIds.filter((id) => id !== agentId);

	if (otherIds.length === 0) {
		return true;
	}

	const targets = await db.query.agentProfile.findMany({
		where: {
			id: { in: otherIds },
		},
		columns: {
			id: true,
			userId: true,
			organizationId: true,
			visibility: true,
		},
	});

	// Do not reveal which requested IDs exist.
	if (targets.length !== otherIds.length) {
		return false;
	}

	const externalTargets = targets.filter((target) => target.userId !== userId);

	if (externalTargets.some((target) => !target.userId)) {
		return false;
	}

	const visibilityContext = await loadVisibilityContext([userId, ...externalTargets.map((target) => target.userId)]);

	return externalTargets.every((target) => canViewResource(visibilityContext, userId, target));
}

export function presenceUnavailable(cause: unknown) {
	logger.warn("presence write unavailable", serializeError(cause));

	return {
		cause: "Presence service unavailable",
	} as const;
}
