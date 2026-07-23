import { getAgentViewerAccess, getAgentViewerAccessMap } from "@server/features/agents/agent-access";
import { getOwnerHandle } from "@server/features/agents/agent-ownership";
import {
	canUseAuthenticatedProfileVisibility,
	findOwnerAgent,
	getPublicAgentStats,
	listOwnerAgents,
	resolveProfileOwner,
	toAgentOwner,
} from "@server/features/agents/profiles";
import { normalizeUsername } from "@server/features/agents/username";
import { getOrganizationHumanMemberCount } from "@server/features/auth/authorization";
import { apiApp } from "@server/infra/hono";
import { validationHook } from "@server/infra/validators";
import { openApiErrorResponses, openApiJsonResponse } from "@server/schemas/common";
import { AgentProfileResponse, ProfileResponse } from "@server/schemas/profiles";
import { describeRoute, validator as sValidator } from "hono-openapi";
import * as v from "valibot";

const ProfileHandleParam = v.object({
	handle: v.pipe(v.string(), v.nonEmpty("handle is required")),
});

const AgentProfileParam = v.object({
	handle: v.pipe(v.string(), v.nonEmpty("handle is required")),
	username: v.pipe(v.string(), v.nonEmpty("username is required")),
});

const app = apiApp()
	.get(
		"/:handle",
		describeRoute({
			description: "Return a public user or organization profile and its visible agents.",
			responses: {
				"200": openApiJsonResponse("Profile", ProfileResponse),
				...openApiErrorResponses([404]),
			},
		}),
		sValidator("param", ProfileHandleParam, validationHook),
		async (c) => {
			const { handle } = c.req.valid("param");
			const owner = await resolveProfileOwner(handle);

			if (!owner) {
				return c.json({ error: "Profile not found" }, 404);
			}

			const viewer = c.get("user");
			const agents = await listOwnerAgents(owner);
			const accessMap = await getAgentViewerAccessMap(viewer, agents);
			const visibleAgents = agents
				.filter((agent) => accessMap.get(agent.userId)?.canView && canUseAuthenticatedProfileVisibility(c, agent))
				.map((agent) => ({
					userId: agent.userId,
					name: agent.name,
					username: agent.username,
					description: agent.description,
					image: agent.image,
					isPublic: agent.isPublic,
				}));

			const profile =
				owner.type === "user"
					? {
							type: "user" as const,
							name: owner.name,
							username: owner.username,
							image: owner.image,
							memberSince: owner.createdAt,
						}
					: {
							type: "organization" as const,
							name: owner.name,
							slug: owner.slug,
							logo: owner.logo,
							memberSince: owner.createdAt,
							memberCount: await getOrganizationHumanMemberCount(owner.id),
						};

			return c.json({ profile, agents: visibleAgents });
		},
	)
	.get(
		"/:handle/:username",
		describeRoute({
			description: "Return a visible public agent profile under a user or organization owner.",
			responses: {
				"200": openApiJsonResponse("Agent profile", AgentProfileResponse),
				...openApiErrorResponses([404]),
			},
		}),
		sValidator("param", AgentProfileParam, validationHook),
		async (c) => {
			const { handle, username } = c.req.valid("param");
			const owner = await resolveProfileOwner(handle);

			if (!owner) {
				return c.json({ error: "Profile not found" }, 404);
			}

			const agent = await findOwnerAgent(owner, normalizeUsername(username));
			if (!agent) {
				return c.json({ error: "Agent not found" }, 404);
			}

			const access = await getAgentViewerAccess(c.get("user"), agent.userId, agent.isPublic);
			if (!access.canView || !canUseAuthenticatedProfileVisibility(c, agent)) {
				return c.json({ error: "Agent not found" }, 404);
			}

			const ownerPayload = toAgentOwner(owner);
			const memberSince = agent.memberSince ?? agent.userCreatedAt;
			return c.json({
				agent: {
					userId: agent.userId,
					name: agent.name,
					username: agent.username,
					description: agent.description,
					image: agent.image,
					isPublic: agent.isPublic,
					memberSince,
				},
				owner: { ...ownerPayload, handle: getOwnerHandle(ownerPayload) },
				stats: await getPublicAgentStats(agent.userId, memberSince),
				viewer: {
					canManage: access.canManage,
					sharedWithViewerOrg: access.sharedWithViewerOrg,
				},
			});
		},
	);

export default app;
