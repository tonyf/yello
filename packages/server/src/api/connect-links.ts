import { db } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import * as schema from "@server/db/schema";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAuth, requireHuman } from "@server/features/auth";
import { lockConnectionPair, usersShareOrganization } from "@server/features/connections/access";
import { connectLinkToken, resolveConnectLinkToken } from "@server/features/connections/connect-link";
import { serverUsageIdentity } from "@server/http/server-usage";
import { sendLinkConnectionEmail } from "@server/infra/email";
import { logger, serializeError } from "@server/infra/logger";
import { getWebUrl } from "@server/infra/portless";
import { rateLimit } from "@server/infra/rate-limit";
import { captureServerUsage } from "@server/infra/server-usage";
import { ConnectLinkAcceptResponse, ConnectLinkResponse, ConnectLinkTokenParams } from "@server/schemas/connect-links";
import { and, eq, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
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
		"/:token/accept",
		rateLimit({ name: "connect-link-accept", limit: 30, windowSeconds: 60 * 60 }),
		// Accepting connects the signed-in person, so only Yello's own pages may ask for it.
		async (c, next) => {
			const origin = c.req.header("origin");

			if (origin && origin !== new URL(getWebUrl()).origin && origin !== new URL(c.req.url).origin)
				return c.json({ error: "This request must come from Yello." }, 403);

			await next();
		},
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

			/*
			 * A reset or forged link looks the same as one whose owner can't be reached.
			 */
			if (!ownerId) return c.json({ error: "This connect link doesn't work anymore." }, 404);

			/*
			 * Opening your own link is a no-op worth explaining.
			 */
			if (ownerId === user.id) return c.json({ error: "This is your own connect link." }, 400);

			const [userAId, userBId] = user.id < ownerId ? [user.id, ownerId] : [ownerId, user.id];

			/*
			 * One transaction creates the connection and settles both directions' rules.
			 *
			 * Every check that decides the outcome runs here under a lock. The link is checked again
			 * under a lock on its row, so a reset that returned before this commits really did stop the
			 * link, and the owner's row is share-locked while their eligibility is checked. The pair lock then orders this against requests being
			 * filed or accepted between the same people. A pending request between the pair is accepted rather
			 * than discarded, even when the pair is already connected, and its sender keeps the policy
			 * they chose. When this creates the connection, people who share an organization keep any
			 * rules they already set for each other; otherwise each direction starts on live defaults,
			 * which clears a custom policy left from an earlier connection.
			 */
			const outcome = await db.transaction(async (tx) => {
				/*
				 * A deleted or banned owner and an owner without a profile can't be connected with. The row
				 * stays share-locked, so a ban, handle removal or deletion waits for this decision to commit.
				 * It runs before the link recheck, which writes a row that needs the owner to exist.
				 */
				const [owner] = await tx
					.select({ id: schema.user.id, name: schema.user.name, email: schema.user.email })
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
					.for("share");

				if (!owner) return { outcome: "unavailable" } as const;

				if (!(await resolveConnectLinkToken(token, tx))) return { outcome: "unavailable" } as const;

				await lockConnectionPair(tx, user.id, owner.id);

				const shareOrganization = await usersShareOrganization(user.id, owner.id, undefined, tx);

				const [created] = await tx
					.insert(schema.connection)
					.values({ userAId, userBId })
					.onConflictDoNothing({ target: [schema.connection.userAId, schema.connection.userBId] })
					.returning({ id: schema.connection.id });

				const pending = await tx
					.update(schema.connectionRequest)
					.set({ acceptedAt: new Date() })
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
					)
					.returning({
						fromUserId: schema.connectionRequest.fromUserId,
						sendApprovedAt: schema.connectionRequest.sendApprovedAt,
						policy: schema.connectionRequest.policy,
					});

				for (const [from, to] of [
					[user.id, owner.id],
					[owner.id, user.id],
				] as const) {
					const requested = pending.find(
						(request) => request.fromUserId === from && request.sendApprovedAt !== null,
					);

					/*
					 * A sender's approved request carries their choice, and a null policy chose live defaults.
					 * Writing it matches accepting the request directly, even over an organization rule. An
					 * agent's proposal the sender never approved is settled but chose nothing.
					 */
					if (requested) {
						const stored = requested.policy === null ? null : toJsonb(requested.policy);

						await tx
							.insert(schema.connectionPreference)
							.values({ userId: from, peerUserId: to, policy: stored })
							.onConflictDoUpdate({
								target: [schema.connectionPreference.userId, schema.connectionPreference.peerUserId],
								set: { policy: stored },
							});

						continue;
					}

					/*
					 * An existing connection keeps the rules it already has.
					 */
					if (!created) continue;

					const reset = tx
						.insert(schema.connectionPreference)
						.values({ userId: from, peerUserId: to, policy: null });

					await (shareOrganization
						? reset.onConflictDoNothing()
						: reset.onConflictDoUpdate({
								target: [schema.connectionPreference.userId, schema.connectionPreference.peerUserId],
								set: { policy: null },
							}));
				}

				return created
					? ({ outcome: "connected", connectionId: created.id, owner } as const)
					: ({ outcome: "alreadyConnected", owner } as const);
			});

			/*
			 * The link was reset, or its owner banned or left without a profile, while this was in flight.
			 */
			if (outcome.outcome === "unavailable")
				return c.json({ error: "This connect link doesn't work anymore." }, 404);

			const { owner } = outcome;

			const alreadyConnected = outcome.outcome === "alreadyConnected";

			if (outcome.outcome === "connected") {
				captureServerUsage({ event: "connect_link_accepted" }, serverUsageIdentity(c));

				/*
				 * Tell the owner who used their link, so a stranger with a leaked link is noticed.
				 * Delivery never fails the accept.
				 */
				void (async () => {
					const [visitor] = await db
						.select({ name: schema.user.name, username: schema.user.username })
						.from(schema.user)
						.where(eq(schema.user.id, user.id))
						.limit(1);

					await sendLinkConnectionEmail(
						owner.email,
						{
							peerName: visitor?.name || `@${visitor?.username}`,
							dashboardUrl: `${getWebUrl()}/dashboard/connections?person=${user.id}`,
						},
						// A visitor who reconnects after a removal is a new event worth its own email.
						{ idempotencyKey: `connect-link/${outcome.connectionId}` },
					);
				})().catch((error) => logger.warn("Connect link email failed", serializeError(error)));
			}

			return c.json({ peerUserId: owner.id, alreadyConnected }, 200);
		},
	);

export default app;

/*
 * Resetting a link revokes it, so it is account maintenance and stays available to people who
 * haven't accepted revised terms. index.ts mounts this before the legal guard.
 */
export const connectLinkReset = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.use("*", requireHuman)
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
	);
