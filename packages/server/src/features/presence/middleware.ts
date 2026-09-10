import type { AuthenticatedAuthType } from "@server/features/auth";
import { canReadPresence } from "@server/features/presence/access";
import { createMiddleware } from "hono/factory";

export const requirePresenceReadAccess = createMiddleware<
	{
		Variables: AuthenticatedAuthType;
	},
	string,
	{ out: { query: { agentIds: string[] } } }
>(async (c, next) => {
	const user = c.get("user");
	const agent = c.get("agent");
	const activeOrganizationId = c.get("activeOrganizationId");
	const { agentIds } = c.req.valid("query");

	const allowed = await canReadPresence(user.id, agent?.id ?? null, agentIds, activeOrganizationId);

	if (!allowed) {
		return c.json(
			{
				error: "You do not have permission to view presence for one or more agents",
			},
			403,
		);
	}

	await next();
});
