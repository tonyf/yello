import { db } from "@server/db";
import { usersAreConnected } from "@server/features/connections/access";
import { logger, serializeError } from "@server/infra/logger";

/**
 * Returns whether the caller may read presence for every requested agent.
 *
 * Humans may read presence for agents they own.
 *
 * Agents may read presence for:
 * - themselves
 * - agents owned by the same user
 * - public agents owned by a connected user
 *
 * The entire requested ID set must be visible. Missing or inaccessible
 * agents cause the request to fail rather than being filtered out.
 */
export async function canReadPresence(
	userId: string,
	agentId: string | null,
	agentIds: string[],
	activeOrganizationId?: string | null,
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
			isPublic: true,
		},
	});

	// Do not reveal which requested IDs exist.
	if (targets.length !== otherIds.length) {
		return false;
	}

	const externalTargets = targets.filter((target) => target.userId !== userId);

	if (externalTargets.some((target) => !target.userId || !target.isPublic)) {
		return false;
	}

	const connected = await Promise.all(
		externalTargets.map((target) => usersAreConnected(userId, target.userId!, activeOrganizationId)),
	);

	return connected.every(Boolean);
}

export function presenceUnavailable(error: unknown) {
	logger.warn("presence write unavailable", serializeError(error));

	return {
		error: "Presence service unavailable",
	} as const;
}
