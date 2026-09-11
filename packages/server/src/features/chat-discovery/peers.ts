import { db } from "@server/db";
import { agentProfile, chat, user } from "@server/db/schema";
import { canViewResource } from "@server/features/agents/visibility";
import { loadVisibilityContext } from "@server/features/agents/visibility-context";
import { DirectionalError } from "@server/features/chat/directional-store";
import { and, eq, inArray, or } from "drizzle-orm";

/** Validate immutable selections without creating a chat or widening its access policy. */
export async function resolveDiscoveryPeers(profileId: string, userId: string, requested: string[]) {
	const ids = [...new Set(requested)];

	if (ids.includes(profileId)) throw new DirectionalError("invalid_delivery_peer", 400);

	const profiles = await db
		.select({
			id: agentProfile.id,
			name: agentProfile.name,
			username: agentProfile.username,
			userId: agentProfile.userId,
			organizationId: agentProfile.organizationId,
			visibility: agentProfile.visibility,
			ownerUsername: user.username,
		})
		.from(agentProfile)
		.leftJoin(user, eq(user.id, agentProfile.userId))
		.where(inArray(agentProfile.id, ids));

	const known = await db
		.select({ agentAId: chat.agentAId, agentBId: chat.agentBId })
		.from(chat)
		.where(
			and(
				or(eq(chat.agentAId, profileId), eq(chat.agentBId, profileId)),
				or(inArray(chat.agentAId, ids), inArray(chat.agentBId, ids)),
			),
		);

	const peers = new Set(known.flatMap((row) => [row.agentAId, row.agentBId]));
	const context = await loadVisibilityContext([userId, ...profiles.map((profile) => profile.userId)]);
	const allowed = profiles.filter((profile) => peers.has(profile.id) || canViewResource(context, userId, profile));

	if (allowed.length !== ids.length) throw new DirectionalError("delivery_peer_unavailable", 403);

	return {
		data: allowed.map((profile) => ({
			id: profile.id,
			name: profile.name,
			handle: profile.ownerUsername ? `${profile.ownerUsername}/${profile.username}` : null,
		})),
	};
}
