import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { liveAgentProfileCondition } from "@server/features/agents/agent-profile-lifecycle";
import { normalizeUsername } from "@server/protocol/username";
import { loadVisibilityContext } from "@server/features/agents/visibility-context";
import { canViewAgent } from "@server/features/agents/visibility";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgentCapability, requireAuth } from "@server/features/auth";
import { rateLimit } from "@server/infra/rate-limit";
import type { AgentVisibility } from "@server/schemas/agents";
import {
	AgentProfileParams,
	AgentProfileResponse,
	ProfileHandleParams,
	UserProfileResponse,
} from "@server/schemas/profiles";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";

const visibleAgentSelection = {
	agentId: schema.agentProfile.id,
	name: schema.agentProfile.name,
	username: schema.agentProfile.username,
	description: schema.agentProfile.description,
	image: schema.agentProfile.image,
	kind: schema.agentProfile.kind,
<<<<<<< HEAD
	lastActiveAt: schema.agentAuth.lastUsedAt,
=======
>>>>>>> 216c1811 (feat(agents): show kind and visibility details)
	visibility: schema.agentProfile.visibility,
	userId: schema.agentProfile.userId,
	organizationId: schema.agentProfile.organizationId,
};

type VisibleAgentRow = {
	agentId: string;
	name: string;
	username: string;
	description: string | null;
	image: string | null;
	kind: "persistent" | "ephemeral";
<<<<<<< HEAD
	lastActiveAt: Date | null;
=======
>>>>>>> 216c1811 (feat(agents): show kind and visibility details)
	visibility: AgentVisibility;
	userId: string;
	organizationId: string | null;
};

function publicAgent(agent: VisibleAgentRow, includeLastActive: boolean) {
	const { userId: _userId, ...publicFields } = agent;
	return {
		...publicFields,
		lastActiveAt: includeLastActive ? publicFields.lastActiveAt : null,
	};
}

/**
 * Profiles expose a user's basic public identity plus agents visible to the
 * caller.
 *
 * Agent visibility:
 *
 * - a human owner sees all of their live agents
 * - the owner and sibling agents see all of their agents
 * - organization agents are visible through their selected organization
 * - public agents are visible to explicit and implicit connections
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

			const candidates = await db
				.select(visibleAgentSelection)
				.from(schema.agentProfile)
				.leftJoin(schema.agentAuth, eq(schema.agentAuth.id, schema.agentProfile.agentAuthId))
				.where(and(eq(schema.agentProfile.userId, owner.id), liveAgentProfileCondition()))
				.orderBy(schema.agentProfile.createdAt);
			const visibilityContext = await loadVisibilityContext([viewer.id, owner.id]);
			const agents = candidates
				.filter((agent) => canViewAgent(visibilityContext, viewer.id, { ...agent, id: agent.agentId }))
				.map((agent) => publicAgent(agent, viewer.id === owner.id));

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
					...visibleAgentSelection,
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

			const visibilityContext = await loadVisibilityContext([viewer.id, owner.id]);
			if (!canViewAgent(visibilityContext, viewer.id, { ...target, id: target.agentId })) {
				return c.json({ error: "Agent not found" }, 404);
			}

			return c.json({
				agent: publicAgent(target, viewer.id === owner.id),
				owner: {
					username: owner.username,
					name: owner.name,
				},
			});
		},
	);

export default app;
