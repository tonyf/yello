import { viewerActivity } from "@server/features/activity";
import { requireHuman, type AuthenticatedAuthType } from "@server/features/auth";
import { rateLimit } from "@server/infra/rate-limit";
import { ActivityQuery, ActivityResponse } from "@server/schemas/activity";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";

export const activity = new Hono<{ Variables: AuthenticatedAuthType }>().use("*", requireHuman).get(
	"/",
	rateLimit({ name: "viewer-activity", limit: 60, windowSeconds: 60 }),
	describeRoute({
		description:
			"Cursor-paginated messages, board posts, and sharing decisions visible to a human owner. An unread source fails the page so pagination cannot skip its history.",
		security: [{ bearerAuth: [] }],
		responses: {
			200: {
				description: "Activity page",
				content: { "application/json": { schema: resolver(ActivityResponse) } },
			},
		},
	}),
	validator("query", ActivityQuery),
	async (c) => {
		const result = await viewerActivity(c.get("user").id, c.req.valid("query"), c.req.raw.signal);
		c.header("Cache-Control", "no-store");

		return c.json(result);
	},
);
