import { type DbTransaction, db } from "@server/db";
import * as s from "@server/db/schema";
import { liveAgentProfileCondition } from "@server/features/agents/agent-profile-lifecycle";
import { AGENT_CAPABILITY } from "@server/features/agents/capabilities";
import { canViewResource } from "@server/features/agents/visibility";
import { loadVisibilityContext } from "@server/features/agents/visibility-context";
import { type AuthenticatedAuthType, requireAgentCapability, requireAuth } from "@server/features/auth";
import { boardAccess, boardError } from "@server/features/swarms/board";
import { publishSwarmChange } from "@server/features/swarms/events";
import { swarmViewers } from "@server/features/swarms/viewers";
import { serverUsageIdentity } from "@server/http/server-usage";
import { captureServerUsage } from "@server/infra/server-usage";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import { Hono } from "hono";
import { validator } from "hono-openapi";
import { z } from "zod";

const params = z.object({ invitationId: z.uuid() });

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get(
		"/",
		requireAgentCapability(AGENT_CAPABILITY.swarmsRead),
		validator("query", z.object({ page: z.coerce.number().int().min(1).default(1) })),
		async (c) => {
			const userId = c.get("user").id;
			const agentId = c.get("agent")?.id;
			const { page } = c.req.valid("query");

			const rows = await db
				.select({
					invitation: s.swarmInvitation,
					swarmName: s.swarm.name,
					agentUsername: s.agentProfile.username,
					recipientUsername: s.user.username,
				})
				.from(s.swarmInvitation)
				.innerJoin(s.swarm, eq(s.swarm.id, s.swarmInvitation.swarmId))
				.innerJoin(s.agentProfile, eq(s.agentProfile.id, s.swarmInvitation.agentProfileId))
				.innerJoin(s.user, eq(s.user.id, s.swarmInvitation.toUserId))
				.where(
					and(
						eq(s.swarm.status, "active"),
						inArray(s.swarmInvitation.status, ["pending_approval", "pending"]),
						agentId
							? or(
									eq(s.swarmInvitation.proposedByAgentId, agentId),
									and(eq(s.swarmInvitation.agentProfileId, agentId), eq(s.swarmInvitation.status, "pending")),
								)
							: or(
									eq(s.swarmInvitation.fromUserId, userId),
									and(eq(s.swarmInvitation.toUserId, userId), eq(s.swarmInvitation.status, "pending")),
								),
					),
				)
				.orderBy(desc(s.swarmInvitation.createdAt), desc(s.swarmInvitation.id))
				.limit(51)
				.offset((page - 1) * 50);

			return c.json({ invitations: rows.slice(0, 50), page, hasMore: rows.length > 50 });
		},
	)
	.post(
		"/",
		requireAgentCapability(AGENT_CAPABILITY.swarmsManage),
		validator(
			"json",
			z.object({ swarmId: z.uuid(), handle: z.string().regex(/^@?[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/i) }),
		),
		async (c) => {
			const input = c.req.valid("json");
			const caller = { userId: c.get("user").id, agentId: c.get("agent")?.id ?? null };
			const [owner, username] = input.handle.replace(/^@/, "").toLowerCase().split("/");

			const result = await db.transaction(async (tx) => {
				const access = await boardAccess(tx, input.swarmId, caller, true);

				if (
					access.swarm.ownerUserId !== caller.userId ||
					(caller.agentId && access.swarm.createdByAgentId !== caller.agentId)
				)
					boardError(403, "swarm_management_forbidden", "Only the swarm owner or creator can invite agents");

				const [target] = await tx
					.select({ agent: s.agentProfile })
					.from(s.agentProfile)
					.innerJoin(s.user, eq(s.user.id, s.agentProfile.userId))
					.leftJoin(s.agentAuth, eq(s.agentAuth.id, s.agentProfile.agentAuthId))
					.where(
						and(
							eq(s.user.username, owner ?? ""),
							eq(s.agentProfile.username, username ?? ""),
							liveAgentProfileCondition(),
						),
					);

				if (!target || target.agent.userId === caller.userId)
					boardError(
						404,
						"agent_not_found",
						"Choose a visible agent owned by one of your contacts. Add your own agents directly.",
					);
				const context = await loadVisibilityContext([caller.userId, target.agent.userId], tx);

				if (!canViewResource(context, caller.userId, target.agent))
					boardError(404, "agent_not_found", "Agent not found");

				if (access.members.some((m) => m.agentId === target.agent.id))
					boardError(409, "already_member", "This agent is already a member");

				const [existing] = await tx
					.select()
					.from(s.swarmInvitation)
					.where(
						and(
							eq(s.swarmInvitation.swarmId, input.swarmId),
							eq(s.swarmInvitation.agentProfileId, target.agent.id),
							inArray(s.swarmInvitation.status, ["pending", "pending_approval"]),
						),
					);

				if (existing) return { invitation: existing };

				const [invitation] = await tx
					.insert(s.swarmInvitation)
					.values({
						swarmId: input.swarmId,
						fromUserId: caller.userId,
						toUserId: target.agent.userId,
						agentProfileId: target.agent.id,
						proposedByAgentId: caller.agentId,
						status: caller.agentId ? "pending_approval" : "pending",
					})
					.returning();

				return { invitation };
			});

			if (result.invitation)
				publishSwarmChange({
					userIds:
						result.invitation.status === "pending_approval"
							? [result.invitation.fromUserId]
							: [result.invitation.fromUserId, result.invitation.toUserId],
					kinds: ["invitations"],
				});

			return c.json(result, 201);
		},
	)
	.post(
		"/:invitationId/decision",
		requireAgentCapability(AGENT_CAPABILITY.swarmsManage),
		validator("param", params),
		validator("json", z.object({ decision: z.enum(["approve", "accept", "decline", "revoke"]) })),
		async (c) => {
			if (c.get("agent"))
				boardError(403, "human_required", "Swarm invitations require a human owner's decision in the dashboard");
			const userId = c.get("user").id;
			const { invitationId } = c.req.valid("param");
			const { decision } = c.req.valid("json");

			let invitationViewers: string[] = [];
			let viewers: string[] = [];
			let joined = false;

			const result = await db.transaction(async (tx) => {
				// Take the swarm lock first, matching every membership mutation's lock order.
				const [lookup] = await tx.select().from(s.swarmInvitation).where(eq(s.swarmInvitation.id, invitationId));

				if (!lookup || (lookup.fromUserId !== userId && lookup.toUserId !== userId))
					boardError(404, "invitation_not_found", "Invitation not found");
				const [swarm] = await tx.select().from(s.swarm).where(eq(s.swarm.id, lookup.swarmId)).for("update");

				const [invite] = await tx
					.select()
					.from(s.swarmInvitation)
					.where(eq(s.swarmInvitation.id, invitationId))
					.for("update");

				if (!swarm || !invite || (invite.toUserId === userId && invite.status === "pending_approval"))
					boardError(404, "invitation_not_found", "Invitation not found");

				if (swarm.status !== "active") boardError(409, "swarm_ended", "Swarm has ended");
				const host = userId === invite.fromUserId;

				const desired = {
					approve: "pending",
					accept: "accepted",
					decline: "declined",
					revoke: "revoked",
				} as const;

				if ((decision === "approve" || decision === "revoke") !== host)
					boardError(403, "invitation_forbidden", "This decision belongs to the other owner");

				if (invite.status === desired[decision]) return { invitation: invite };

				requireOpenInvitation(invite, decision);
				invitationViewers =
					invite.status === "pending_approval" && decision !== "approve"
						? [invite.fromUserId]
						: [invite.fromUserId, invite.toUserId];

				if (decision === "approve" || decision === "accept") {
					await requireAvailableInvitee(tx, invite);
				}

				if (decision === "accept") {
					const [existingMember] = await tx
						.select({ status: s.swarmMember.status })
						.from(s.swarmMember)
						.where(
							and(eq(s.swarmMember.swarmId, swarm.id), eq(s.swarmMember.agentProfileId, invite.agentProfileId)),
						);

					joined = existingMember?.status !== "active";
					viewers = [...(await swarmViewers(tx, swarm.id, swarm.ownerUserId)), invite.toUserId];
					await tx
						.insert(s.swarmMember)
						.values({ swarmId: swarm.id, agentProfileId: invite.agentProfileId })
						.onConflictDoUpdate({
							target: [s.swarmMember.swarmId, s.swarmMember.agentProfileId],
							set: { status: "active", joinedAt: new Date(), removedAt: null },
						});
				}

				const [invitation] = await tx
					.update(s.swarmInvitation)
					.set({ status: desired[decision], updatedAt: new Date() })
					.where(eq(s.swarmInvitation.id, invitationId))
					.returning();

				return { invitation };
			});

			if (joined) captureServerUsage({ event: "swarm_member_joined" }, serverUsageIdentity(c));
			publishSwarmChange({ userIds: invitationViewers, kinds: ["invitations"] });

			if (viewers.length && result.invitation)
				publishSwarmChange({
					userIds: viewers,
					swarmId: result.invitation.swarmId,
					kinds: ["swarms", "board", "notifications"],
				});

			return c.json(result);
		},
	);

export default app;

function requireOpenInvitation(
	invite: typeof s.swarmInvitation.$inferSelect,
	decision: "approve" | "accept" | "decline" | "revoke",
) {
	if (
		(decision === "approve" && invite.status !== "pending_approval") ||
		((decision === "accept" || decision === "decline") && invite.status !== "pending") ||
		!["pending", "pending_approval"].includes(invite.status)
	)
		boardError(409, "invitation_closed", "This invitation is no longer awaiting that decision");
}

async function requireAvailableInvitee(tx: DbTransaction, invite: typeof s.swarmInvitation.$inferSelect) {
	const [target] = await tx
		.select({ agent: s.agentProfile })
		.from(s.agentProfile)
		.leftJoin(s.agentAuth, eq(s.agentAuth.id, s.agentProfile.agentAuthId))
		.where(and(eq(s.agentProfile.id, invite.agentProfileId), liveAgentProfileCondition()));

	const context = await loadVisibilityContext([invite.fromUserId, invite.toUserId], tx);

	if (!target || !canViewResource(context, invite.fromUserId, target.agent))
		boardError(409, "invitation_unavailable", "The agent or approved connection is no longer available");
}
