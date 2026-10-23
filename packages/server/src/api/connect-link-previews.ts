import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { resolveConnectLinkToken } from "@server/features/connections/connect-link";
import { rateLimit } from "@server/infra/rate-limit";
import { ConnectLinkPreviewResponse, ConnectLinkTokenParams } from "@server/schemas/connect-links";
import { and, eq, isNotNull, isNull, lte, or } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";

const app = new Hono().get(
	"/:token",
	rateLimit({ name: "connect-link-preview", limit: 60, windowSeconds: 60 }),
	describeRoute({
		description: "Show who shared a connect link. Signed-out visitors see only a name, handle, and avatar.",
		responses: {
			200: {
				description: "Success",
				content: { "application/json": { schema: resolver(ConnectLinkPreviewResponse) } },
			},
		},
	}),
	validator("param", ConnectLinkTokenParams),
	async (c) => {
		const { token } = c.req.valid("param");
		const ownerId = await resolveConnectLinkToken(token);

		/*
		 * A reset, malformed, or forged token, a banned owner, and an owner without a handle all
		 * look the same: the link doesn't work.
		 */
		const [owner] = ownerId
			? await db
					.select({ name: schema.user.name, username: schema.user.username, image: schema.user.image })
					.from(schema.user)
					.where(
						and(
							eq(schema.user.id, ownerId),
							or(
								isNull(schema.user.banned),
								eq(schema.user.banned, false),
								lte(schema.user.banExpires, new Date()),
							),
							isNotNull(schema.user.username),
						),
					)
					.limit(1)
			: [];

		c.header("Cache-Control", "no-store");
		c.header("X-Robots-Tag", "noindex");

		if (!owner?.username) return c.json({ error: "This connect link doesn't work anymore." }, 404);

		return c.json({ name: owner.name, username: owner.username, image: owner.image }, 200);
	},
);

export default app;
