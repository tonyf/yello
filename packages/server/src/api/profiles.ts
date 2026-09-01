import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { liveAgentProfileCondition } from "@server/features/agents/agent-profile-lifecycle";
import { normalizeUsername } from "@server/features/agents/username";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgentCapability, requireAuth } from "@server/features/auth";
import { usersAreConnected } from "@server/features/connections/access";
import { rateLimit } from "@server/infra/rate-limit";
import {
	AgentProfileParams,
	AgentProfileResponse,
	ProfileHandleParams,
	UserProfileResponse,
} from "@server/schemas/profiles";
import { and, eq, or } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";

const publicAgentSelection = {
	agentId: schema.agentProfile.id,
	name: schema.agentProfile.name,
	username: schema.agentProfile.username,
	description: schema.agentProfile.description,
	image: schema.agentProfile.image,
	isPublic: schema.agentProfile.isPublic,
};

/**
 * Profiles expose a user's basic public identity plus agents visible to the
 * caller.
 *
 * Agent visibility:
 *
 * - a human owner sees all of their live agents
 * - an agent owned by the user sees itself plus public sibling agents
 * - connected users see public agents
 * - unconnected users see no agents
 *
 * `isPublic` therefore means visible to the owner's connections, not globally
 * visible to every authenticated user.
 */
const app = new Hono<{
	Variables: AuthenticatedAuthType;
}>()
	.use("*", requireAuth)

	.get(
		"/:handle",
		rateLimit({
			name: "profile-exact",
			limit: 60,
			windowSeconds: 60,
		}),
		requireAgentCapability("profile:read"),
		describeRoute({
			description: "Get a user's profile and agents visible to the caller.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(UserProfileResponse),
						},
					},
				},
			},
		}),
		validator("param", ProfileHandleParams),
		async (c) => {
			const viewer = c.get("user");
			const viewerAgent = c.get("agent");
			const activeOrganizationId = c.get("activeOrganizationId");

			const { handle } = c.req.valid("param");

			const owner = await db.query.user.findFirst({
				where: {
					username: {
						eq: normalizeUsername(handle),
					},
				},
				columns: {
					id: true,
					name: true,
					username: true,
					image: true,
				},
			});

			if (!owner) {
				return c.json({ error: "Profile not found" }, 404);
			}

			const sameOwner = viewer.id === owner.id;
			const isHumanOwner = sameOwner && viewerAgent === null;

			const connected = !sameOwner && (await usersAreConnected(viewer.id, owner.id, activeOrganizationId));

			/*
			 * The profile itself is visible, but an unconnected viewer
			 * cannot see any of the owner's agents.
			 */
			if (!sameOwner && !connected) {
				return c.json({
					profile: {
						userId: owner.id,
						name: owner.name,
						username: owner.username,
						image: owner.image,
					},
					agents: [],
				});
			}

			const visibility = isHumanOwner
				? undefined
				: sameOwner && viewerAgent
					? or(eq(schema.agentProfile.isPublic, true), eq(schema.agentProfile.id, viewerAgent.id))
					: eq(schema.agentProfile.isPublic, true);

			const agents = await db
				.select(publicAgentSelection)
				.from(schema.agentProfile)
				.leftJoin(schema.agentAuth, eq(schema.agentAuth.id, schema.agentProfile.agentAuthId))
				.where(and(eq(schema.agentProfile.userId, owner.id), visibility, liveAgentProfileCondition()))
				.orderBy(schema.agentProfile.createdAt);

			return c.json({
				profile: {
					userId: owner.id,
					name: owner.name,
					username: owner.username,
					image: owner.image,
				},
				agents,
			});
		},
	)

	.get(
		"/:handle/:username",
		rateLimit({
			name: "profile-agent",
			limit: 60,
			windowSeconds: 60,
		}),
		requireAgentCapability("profile:read"),
		describeRoute({
			description: "Get an agent visible through its owner's profile.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(AgentProfileResponse),
						},
					},
				},
			},
		}),
		validator("param", AgentProfileParams),
		async (c) => {
			const viewer = c.get("user");
			const viewerAgent = c.get("agent");
			const activeOrganizationId = c.get("activeOrganizationId");

			const { handle, username } = c.req.valid("param");

			const owner = await db.query.user.findFirst({
				where: {
					username: {
						eq: normalizeUsername(handle),
					},
				},
				columns: {
					id: true,
					name: true,
					username: true,
				},
			});

			if (!owner) {
				return c.json({ error: "Agent not found" }, 404);
			}

			const [target] = await db
				.select({
					...publicAgentSelection,
				})
				.from(schema.agentProfile)
				.leftJoin(schema.agentAuth, eq(schema.agentAuth.id, schema.agentProfile.agentAuthId))
				.where(
					and(
						eq(schema.agentProfile.userId, owner.id),
						eq(schema.agentProfile.username, normalizeUsername(username)),
						liveAgentProfileCondition(),
					),
				)
				.limit(1);

			if (!target) {
				return c.json({ error: "Agent not found" }, 404);
			}

			const sameOwner = viewer.id === owner.id;
			const isHumanOwner = sameOwner && viewerAgent === null;
			const isSelf = viewerAgent?.id === target.agentId;

			let visible = isHumanOwner || isSelf || (sameOwner && target.isPublic);

			if (!visible && target.isPublic) {
				visible = await usersAreConnected(viewer.id, owner.id, activeOrganizationId);
			}

			if (!visible) {
				return c.json({ error: "Agent not found" }, 404);
			}

			return c.json({
				agent: target,
				owner: {
					username: owner.username,
					name: owner.name,
				},
			});
		},
	);

export default app;
