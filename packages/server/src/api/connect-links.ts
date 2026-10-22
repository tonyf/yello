import { db } from "@server/db";
import * as schema from "@server/db/schema";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAuth, requireHuman } from "@server/features/auth";
import { connectLinkToken, resolveConnectLinkToken } from "@server/features/connections/connect-link";
import { serverUsageIdentity } from "@server/http/server-usage";
import { getWebUrl } from "@server/infra/portless";
import { rateLimit } from "@server/infra/rate-limit";
import { captureServerUsage } from "@server/infra/server-usage";
import { ConnectLinkAcceptResponse, ConnectLinkResponse, ConnectLinkTokenParams } from "@server/schemas/connect-links";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.use("*", requireHuman)

	.get(
		"/me",
		describeRoute({
			description: "Get your current connect link.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: { description: "Success", content: { "application/json": { schema: resolver(ConnectLinkResponse) } } },
			},
		}),
		async (c) => {
			const user = c.get("user");

			const [link] = await db
				.select({ version: schema.connectLink.version })
				.from(schema.connectLink)
				.where(eq(schema.connectLink.userId, user.id))
				.limit(1);

			return c.json({ url: `${getWebUrl()}/c/${connectLinkToken(user.id, link?.version ?? 0)}` }, 200);
		},
	)

	.post(
		"/me/reset",
		rateLimit({ name: "connect-link-reset", limit: 10, windowSeconds: 60 * 60 }),
		describeRoute({
			description: "Replace your connect link. Every earlier link stops working.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: { description: "Success", content: { "application/json": { schema: resolver(ConnectLinkResponse) } } },
			},
		}),
		async (c) => {
			const user = c.get("user");

			const [link] = await db
				.insert(schema.connectLink)
				.values({ userId: user.id, version: 1 })
				.onConflictDoUpdate({
					target: schema.connectLink.userId,
					set: { version: sql`${schema.connectLink.version} + 1`, rotatedAt: new Date() },
				})
				.returning({ version: schema.connectLink.version });

			return c.json({ url: `${getWebUrl()}/c/${connectLinkToken(user.id, link?.version ?? 1)}` }, 200);
		},
	)

	.post(
		"/:token/accept",
		rateLimit({ name: "connect-link-accept", limit: 30, windowSeconds: 60 * 60 }),
		describeRoute({
			description:
				"Connect with the person who shared this link. Sharing the link was their consent, so no request is filed.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(ConnectLinkAcceptResponse) } },
				},
			},
		}),
		validator("param", ConnectLinkTokenParams),
		async (c) => {
			const user = c.get("user");
			const { token } = c.req.valid("param");
			const ownerId = await resolveConnectLinkToken(token);

			const [owner] = ownerId
				? await db
						.select({ id: schema.user.id })
						.from(schema.user)
						.where(and(eq(schema.user.id, ownerId), eq(schema.user.banned, false)))
						.limit(1)
				: [];

			/*
			 * A reset or forged link and a banned owner look the same to the visitor.
			 */
			if (!owner) return c.json({ error: "This connect link doesn't work anymore." }, 404);

			/*
			 * Opening your own link is a no-op worth explaining.
			 */
			if (owner.id === user.id) return c.json({ error: "This is your own connect link." }, 400);

			const [userAId, userBId] = user.id < owner.id ? [user.id, owner.id] : [owner.id, user.id];

			/*
			 * One transaction creates the connection, starts both directions on live default rules
			 * (clearing any custom policy from an earlier connection), and retires pending requests
			 * between the pair, which the connection now answers.
			 */
			const alreadyConnected = await db.transaction(async (tx) => {
				const [created] = await tx
					.insert(schema.connection)
					.values({ userAId, userBId })
					.onConflictDoNothing({ target: [schema.connection.userAId, schema.connection.userBId] })
					.returning({ id: schema.connection.id });

				if (!created) return true;

				for (const [from, to] of [
					[user.id, owner.id],
					[owner.id, user.id],
				] as const) {
					await tx
						.insert(schema.connectionPreference)
						.values({ userId: from, peerUserId: to, policy: null })
						.onConflictDoUpdate({
							target: [schema.connectionPreference.userId, schema.connectionPreference.peerUserId],
							set: { policy: null },
						});
				}

				await tx
					.delete(schema.connectionRequest)
					.where(
						and(
							inArray(schema.connectionRequest.status, ["pending_send_approval", "pending"]),
							or(
								and(
									eq(schema.connectionRequest.fromUserId, user.id),
									eq(schema.connectionRequest.toUserId, owner.id),
								),
								and(
									eq(schema.connectionRequest.fromUserId, owner.id),
									eq(schema.connectionRequest.toUserId, user.id),
								),
							),
						),
					);

				return false;
			});

			if (!alreadyConnected) captureServerUsage({ event: "connect_link_accepted" }, serverUsageIdentity(c));

			return c.json({ peerUserId: owner.id, alreadyConnected }, 200);
		},
	);

export default app;
