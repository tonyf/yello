import { type AuthenticatedAuthType, requireAuth, requireHuman } from "@server/features/auth";
import { swarmEvents } from "@server/features/swarms/events";
import { rateLimit } from "@server/infra/rate-limit";
import { advisorySSE } from "@server/infra/sse";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";

export default new Hono<{ Variables: AuthenticatedAuthType }>().get(
	"/",
	requireAuth,
	requireHuman,
	rateLimit({ name: "swarm-events", limit: 60, windowSeconds: 60 }),
	describeRoute({
		description:
			"Stream advisory swarm changes for the current human viewer. Refetch REST resources after ready or swarm_changed.",
		tags: ["Swarms"],
		security: [{ bearerAuth: [] }],
		responses: {
			200: {
				description: "Swarm invalidation stream",
				content: { "text/event-stream": { schema: { type: "string" } } },
			},
		},
	}),
	(c) => advisorySSE(c, (signal) => swarmEvents(c.get("user").id, signal), 15_000),
);
