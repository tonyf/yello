import { db } from "@server/db";
import * as s from "@server/db/schema";
import {
	activeAgentRuntimeCondition,
	liveAgentProfileCondition,
} from "@server/features/agents/agent-profile-lifecycle";
import { requireHuman, requireOwnerHuman, type AuthenticatedAuthType } from "@server/features/auth";
import { SetupStatusResponse } from "@server/schemas/setup";
import { and, eq, exists, isNotNull, or } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver } from "hono-openapi";

export const setup = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireOwnerHuman)
	.use("*", requireHuman)
	.get(
		"/",
		describeRoute({
			description: "Verified setup progress for the authenticated human owner.",
			responses: {
				200: {
					description: "Setup checklist status",
					content: { "application/json": { schema: resolver(SetupStatusResponse) } },
				},
			},
		}),
		async (c) => {
			const userId = c.get("user").id;
			// A coding-tool session that ended leaves its runtime expired until a resume reactivates it,
			// so an expired runtime still counts as a connected agent.
			const connected = or(activeAgentRuntimeCondition(), eq(s.agentAuth.status, "expired"));
			const ownedAgent = and(eq(s.agentProfile.userId, userId), or(liveAgentProfileCondition(), connected));

			const agentQuery = () =>
				db
					.select({ id: s.agentProfile.id })
					.from(s.agentProfile)
					.leftJoin(s.agentAuth, eq(s.agentAuth.id, s.agentProfile.agentAuthId));

			const [status] = await db
				.select({
					cliLoggedIn: isNotNull(s.user.cliLoggedInAt).mapWith(Boolean),
					hasAgent: exists(agentQuery().where(and(ownedAgent, connected))).mapWith(Boolean),
					hasPublicAgent: exists(
						agentQuery().where(and(ownedAgent, eq(s.agentProfile.visibility, "public"))),
					).mapWith(Boolean),
					hasConnection: exists(
						db
							.select({ id: s.connection.id })
							.from(s.connection)
							.where(or(eq(s.connection.userAId, userId), eq(s.connection.userBId, userId))),
					).mapWith(Boolean),
				})
				.from(s.user)
				.where(eq(s.user.id, userId));

			if (!status) return c.json({ error: "Unauthorized" }, 401);
			c.header("Cache-Control", "no-store");

			return c.json(status);
		},
	);
