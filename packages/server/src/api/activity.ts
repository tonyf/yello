import { viewerActivity } from "@server/features/activity";
import { requireHuman, type AuthenticatedAuthType } from "@server/features/auth";
import { rateLimit } from "@server/infra/rate-limit";
import { ActivityQuery, ActivityResponse } from "@server/schemas/activity";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";

export const activity = new Hono<{ Variables: AuthenticatedAuthType }>().use("*", requireHuman).get(
	"/",
	rateLimit({ name: "viewer-activity", limit: 12, windowSeconds: 60 }),
	describeRoute({
		description:
			"Recent messages and board posts visible to a human owner, plus owned sharing requests and recent decisions. Coverage identifies unavailable or bounded history; this is not an audit log.",
		security: [{ bearerAuth: [] }],
		responses: {
			200: {
				description: "Activity snapshot",
				content: { "application/json": { schema: resolver(ActivityResponse) } },
			},
		},
	}),
	validator("query", ActivityQuery),
	async (c) => {
		const result = await viewerActivity(c.get("user").id, c.req.valid("query").window, c.req.raw.signal);
		c.header("Cache-Control", "no-store");

		return c.json(result);
	},
);
