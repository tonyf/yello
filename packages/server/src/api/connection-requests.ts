import { db } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import * as schema from "@server/db/schema";
import { decodeActivityCursor, encodeActivityCursor, type ActivityPosition } from "@server/features/activity/cursor";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgentCapability, requireAuth, requireHuman } from "@server/features/auth";
import { lockConnectionPair } from "@server/features/connections/access";
import { serverUsageIdentity, trackServerOperation } from "@server/http/server-usage";
import { sendConnectionRequestEmail } from "@server/infra/email";
import { logger, serializeError } from "@server/infra/logger";
import { getWebUrl } from "@server/infra/portless";
import { rateLimit } from "@server/infra/rate-limit";
import { captureServerUsage } from "@server/infra/server-usage";
import { normalizeUsername } from "@server/protocol/username";
import {
	ConnectionRequestActionBody,
	ConnectionRequestActionResponse,
	ConnectionRequestIdParams,
	ConnectionRequestListQuery,
	ConnectionRequestListResponse,
	ConnectionRequestLookupParams,
	ConnectionRequestLookupResponse,
	CreateConnectionRequestBody,
	CreateConnectionRequestResponse,
	DeleteConnectionRequestResponse,
} from "@server/schemas/connection-requests";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";

function activityAt(row: typeof schema.connectionRequest) {
	return sql`date_trunc('milliseconds', coalesce(${row.acceptedAt}, ${row.rejectedAt}, ${row.sendDeniedAt}, ${row.sendApprovedAt}, ${row.createdAt}))`;
}

function requestListWhere(
	userId: string,
	{ direction, scope, status }: Pick<z.infer<typeof ConnectionRequestListQuery>, "direction" | "scope" | "status">,
	before: ActivityPosition | undefined,
) {
	const activeStatuses: ("pending" | "pending_send_approval")[] =
		direction === "incoming" ? ["pending"] : ["pending_send_approval", "pending"];

	const statusFilter = status ? { eq: status } : scope === "active" ? { in: activeStatuses } : undefined;

	const where: NonNullable<Parameters<typeof db.query.connectionRequest.findMany>[0]>["where"] =
		direction === "incoming" ? { toUserId: { eq: userId } } : { fromUserId: { eq: userId } };

	if (statusFilter) where.status = statusFilter;

	if (before)
		where.RAW = (row) => sql`(${activityAt(row)}, ${row.id}::text) < (${before.at}::timestamp, ${before.key})`;

	return where;
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	.get(
		"/",
		requireHuman,
		describeRoute({
			description: "List the signed-in user's connection requests.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ConnectionRequestListResponse),
						},
					},
				},
			},
		}),
		validator("query", ConnectionRequestListQuery),
		async (c) => {
			const user = c.get("user");
			const { direction, page, pageSize, scope, status, order, cursor } = c.req.valid("query");
			const cursorScope = `connection-requests:${direction}:${scope}:${status ?? "all"}`;
			const before = cursor ? decodeActivityCursor(cursor, user.id, cursorScope) : undefined;
			const where = requestListWhere(user.id, { direction, scope, status }, before);

			const rows = await db.query.connectionRequest.findMany({
				with: {
					fromUser: {
						columns: {
							id: true,
							username: true,
							name: true,
							image: true,
						},
					},
					toUser: {
						columns: {
							id: true,
							username: true,
							name: true,
							image: true,
						},
					},
					proposedByAgent: {
						columns: {
							id: true,
							username: true,
							name: true,
						},
					},
				},
				where,
				// Match the generated status precedence, including when a proposal is released for sending.
				orderBy:
					order === "activity"
						? (row) => [desc(activityAt(row)), desc(row.id)]
						: { createdAt: "desc", id: "desc" },
				offset: order === "created" ? (page - 1) * pageSize : undefined,
				limit: pageSize + 1,
			});

			const last = rows[pageSize - 1];

			const nextCursor =
				order === "activity" && rows.length > pageSize && last
					? encodeActivityCursor(
							user.id,
							{
								at: (
									last.acceptedAt ??
									last.rejectedAt ??
									last.sendDeniedAt ??
									last.sendApprovedAt ??
									last.createdAt
								).toISOString(),
								key: last.id,
							},
							cursorScope,
						)
					: null;

			const pagination: z.infer<typeof ConnectionRequestListResponse>["pagination"] = {
				page,
				pageSize,
				hasMore: rows.length > pageSize,
			};

			if (order === "activity") pagination.nextCursor = nextCursor;

			return c.json({
				data: rows.slice(0, pageSize).map((row) => {
					if (direction === "outgoing") {
						return { ...row, direction };
					}

					const { policy: _senderPolicy, ...incomingRequest } = row;

					return { ...incomingRequest, direction };
				}),
				pagination,
			});
		},
	)

	.get(
		"/lookup/:username",
		rateLimit({
			name: "connection-request-lookup",
			limit: 60,
			windowSeconds: 60,
		}),
		requireHuman,
		describeRoute({
			description: "Look up a prospective connection by exact username.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ConnectionRequestLookupResponse),
						},
					},
				},
			},
		}),
		validator("param", ConnectionRequestLookupParams),
		async (c) => {
			const user = c.get("user");
			const { username } = c.req.valid("param");

			const [target] = await db
				.select({
					userId: schema.user.id,
					username: schema.user.username,
					name: schema.user.name,
					image: schema.user.image,
					bio: schema.user.bio,
				})
				.from(schema.user)
				.where(
					and(
						eq(schema.user.username, normalizeUsername(username)),
						eq(schema.user.banned, false),
						ne(schema.user.id, user.id),
					),
				)
				.limit(1);

			if (!target || target.userId === user.id) {
				return c.json({ error: "User not found" }, 404);
			}

			return c.json({ profile: target });
		},
	)

	.post(
		"/",
		trackServerOperation("connection_request"),
		rateLimit({
			name: "connection-request-create",
			limit: 30,
			windowSeconds: 60 * 60,
		}),
		requireAgentCapability("connections:request"),
		describeRoute({
			description: "Create a connection request to a user by exact username.",
			security: [{ bearerAuth: [] }],
			responses: {
				201: {
					description: "Created",
					content: {
						"application/json": {
							schema: resolver(CreateConnectionRequestResponse),
						},
					},
				},
			},
		}),
		validator("json", CreateConnectionRequestBody),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");

			const { username, reason, policy } = c.req.valid("json");

			const [toUser] = await db
				.select({
					id: schema.user.id,
					name: schema.user.name,
					username: schema.user.username,
					email: schema.user.email,
				})
				.from(schema.user)
				.where(and(eq(schema.user.username, normalizeUsername(username)), eq(schema.user.banned, false)))
				.limit(1);

			if (!toUser) {
				return c.json({ error: "User not found" }, 404);
			}

			if (toUser.id === user.id) {
				return c.json({ error: "You cannot connect with yourself" }, 400);
			}

			/*
			 * Connections are stored canonically as userAId < userBId.
			 */
			const [userAId, userBId] = user.id < toUser.id ? [user.id, toUser.id] : [toUser.id, user.id];

			/*
			 * The pair lock keeps a connect-link accept from connecting the pair between this check and
			 * the insert, which would leave connected people with an actionable request.
			 */
			const created = await db.transaction(async (tx) => {
				await lockConnectionPair(tx, user.id, toUser.id);

				const existingConnection = await tx.query.connection.findFirst({
					where: { userAId: { eq: userAId }, userBId: { eq: userBId } },
					columns: { id: true },
				});

				if (existingConnection) return { outcome: "already_connected" } as const;

				/*
				 * Human-created requests are immediately approved for sending.
				 *
				 * Agent-created requests remain pending_send_approval until the
				 * user approves them.
				 */
				const [inserted] = await tx
					.insert(schema.connectionRequest)
					.values({
						fromUserId: user.id,
						toUserId: toUser.id,
						proposedByAgentId: agent?.id ?? null,
						reason: reason ?? null,
						policy: agent || policy === undefined ? null : toJsonb(policy),
						sendApprovedAt: agent ? null : new Date(),
					})
					.onConflictDoNothing()
					.returning();

				return inserted ? ({ outcome: "created", request: inserted } as const) : ({ outcome: "pending" } as const);
			});

			if (created.outcome === "already_connected") {
				return c.json(
					{
						error: "Connection already exists",
						code: "already_connected",
					},
					409,
				);
			}

			if (created.outcome === "pending") {
				return c.json(
					{
						error: "A connection request is already pending",
						code: "pending_connection_request",
					},
					409,
				);
			}

			const { request } = created;

			captureServerUsage(
				{ event: "connection_request_created", initiator: agent ? "agent" : "human" },
				serverUsageIdentity(c),
			);

			/*
			 * Email whoever acts next: the sender approves an agent's request,
			 * the recipient answers a human's. Delivery never fails the request,
			 * and the key allows one email per pair a day however often a request
			 * is withdrawn and resent.
			 */
			void (async () => {
				const [fromUser] = await db
					.select({ name: schema.user.name, username: schema.user.username, email: schema.user.email })
					.from(schema.user)
					.where(eq(schema.user.id, user.id))
					.limit(1);

				// A sender with neither a name nor a handle has nothing to show the recipient.
				if (!fromUser?.username) return;

				await sendConnectionRequestEmail(
					agent ? fromUser.email : toUser.email,
					{
						sourcePersonName: fromUser.name || `@${fromUser.username}`,
						targetPersonName: toUser.name || `@${toUser.username}`,
						proposingAgentName: agent?.name ?? null,
						// The link names no request id so a same-day resend matches the idempotency key's payload.
						dashboardUrl: `${getWebUrl()}/dashboard/connections?modal=requests&tab=${agent ? "outgoing" : "incoming"}`,
						kind: agent ? "send-approval" : "incoming",
					},
					{
						idempotencyKey: `connection-request/${user.id}/${toUser.id}/${agent ? "send-approval" : "incoming"}/${new Date().toISOString().slice(0, 10)}`,
					},
				);
			})().catch((error) => logger.warn("Connection request email failed", serializeError(error)));

			return c.json(request, 201);
		},
	)

	.patch(
		"/:id",
		trackServerOperation("connection_decide"),
		requireHuman,
		describeRoute({
			description:
				"Approve or deny sending an agent-proposed connection request, or accept or reject an incoming request.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ConnectionRequestActionResponse),
						},
					},
				},
			},
		}),
		validator("param", ConnectionRequestIdParams),
		validator("json", ConnectionRequestActionBody),
		async (c) => {
			const user = c.get("user");
			const { id } = c.req.valid("param");
			const { action, policy } = c.req.valid("json");

			const request = await db.query.connectionRequest.findFirst({
				where: {
					id: {
						eq: id,
					},
				},
			});

			if (!request || (request.fromUserId !== user.id && request.toUserId !== user.id)) {
				return c.json({ error: "Connection request not found" }, 404);
			}

			if (request.status === "accepted" || request.status === "rejected" || request.status === "send_denied") {
				return c.json({ error: "Connection request not found" }, 404);
			}

			validateRequestAction(request, user.id, action, policy);
			const now = new Date();

			/*
			 * Sender approves an agent-proposed request.
			 */
			if (action === "approve_send") {
				const update: SendApprovalUpdate = { sendApprovedAt: now };

				if (policy !== undefined) update.policy = toJsonb(policy);

				const updated = await updatePendingRequest(id, "pending_send_approval", update);

				/*
				 * The approved request now reaches the recipient, so tell them.
				 */
				void (async () => {
					const people = await db
						.select({
							id: schema.user.id,
							name: schema.user.name,
							username: schema.user.username,
							email: schema.user.email,
						})
						.from(schema.user)
						.where(
							and(
								inArray(schema.user.id, [request.fromUserId, request.toUserId]),
								eq(schema.user.banned, false),
							),
						);

					const fromUser = people.find((person) => person.id === request.fromUserId);
					const toUser = people.find((person) => person.id === request.toUserId);

					if (!fromUser?.username || !toUser) return;

					await sendConnectionRequestEmail(
						toUser.email,
						{
							sourcePersonName: fromUser.name || `@${fromUser.username}`,
							targetPersonName: toUser.name || `@${toUser.username}`,
							proposingAgentName: null,
							dashboardUrl: `${getWebUrl()}/dashboard/connections?modal=requests&tab=incoming`,
							kind: "incoming",
						},
						{
							idempotencyKey: `connection-request/${fromUser.id}/${toUser.id}/incoming/${new Date().toISOString().slice(0, 10)}`,
						},
					);
				})().catch((error) => logger.warn("Connection request email failed", serializeError(error)));

				return c.json(updated, 200);
			}

			/*
			 * Sender denies an agent-proposed request.
			 */
			if (action === "deny_send") {
				const updated = await updatePendingRequest(id, "pending_send_approval", { sendDeniedAt: now });
				captureServerUsage(
					{ event: "connection_request_resolved", decision: "send_denied" },
					serverUsageIdentity(c),
				);

				return c.json(updated, 200);
			}

			/*
			 * Recipient rejects an incoming request.
			 */
			if (action === "reject") {
				const updated = await updatePendingRequest(id, "pending", { rejectedAt: now });
				captureServerUsage({ event: "connection_request_resolved", decision: "rejected" }, serverUsageIdentity(c));

				return c.json(updated, 200);
			}

			/*
			 * Recipient accepts an incoming request.
			 *
			 * The request transition, connection creation, and both
			 * directional connection preferences are committed atomically.
			 */
			if (action === "accept") {
				const updated = await acceptConnectionRequest(request, policy, now);
				captureServerUsage({ event: "connection_request_resolved", decision: "accepted" }, serverUsageIdentity(c));

				return c.json(updated, 200);
			}

			return c.json({ error: "Invalid request action" }, 400);
		},
	)

	.delete(
		"/:id",
		requireHuman,
		describeRoute({
			description: "Withdraw a pending outgoing connection request.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(DeleteConnectionRequestResponse),
						},
					},
				},
			},
		}),
		validator("param", ConnectionRequestIdParams),
		async (c) => {
			const user = c.get("user");
			const { id } = c.req.valid("param");

			const [deleted] = await db
				.delete(schema.connectionRequest)
				.where(
					and(
						eq(schema.connectionRequest.id, id),
						eq(schema.connectionRequest.fromUserId, user.id),
						inArray(schema.connectionRequest.status, ["pending_send_approval", "pending"]),
					),
				)
				.returning({
					id: schema.connectionRequest.id,
				});

			if (!deleted) {
				return c.json({ error: "Connection request not found" }, 404);
			}

			return c.json({ deleted: true }, 200);
		},
	);

export default app;

type ConnectionRequest = typeof schema.connectionRequest.$inferSelect;

type RequestAction = z.infer<typeof ConnectionRequestActionBody>["action"];

type RequestPolicy = z.infer<typeof ConnectionRequestActionBody>["policy"];

function validateRequestAction(
	request: ConnectionRequest,
	userId: string,
	action: RequestAction,
	policy: RequestPolicy,
) {
	const sending = action === "approve_send" || action === "deny_send";

	const valid = sending
		? request.fromUserId === userId && request.status === "pending_send_approval"
		: request.toUserId === userId && request.status === "pending";

	if (!valid)
		throw new HTTPException(400, { res: Response.json({ error: "Invalid request action" }, { status: 400 }) });

	if (policy !== undefined && (action === "deny_send" || action === "reject")) {
		const verb = action === "deny_send" ? "denying" : "rejecting";
		throw new HTTPException(400, {
			res: Response.json({ error: `A policy cannot be attached when ${verb} a request` }, { status: 400 }),
		});
	}
}

async function acceptConnectionRequest(request: ConnectionRequest, policy: RequestPolicy, now: Date) {
	const id = request.id;

	const [userAId, userBId] =
		request.fromUserId < request.toUserId
			? [request.fromUserId, request.toUserId]
			: [request.toUserId, request.fromUserId];

	const updated = await db.transaction(async (tx) => {
		await lockConnectionPair(tx, request.fromUserId, request.toUserId);

		const [accepted] = await tx
			.update(schema.connectionRequest)
			.set({
				acceptedAt: now,
			})
			.where(and(eq(schema.connectionRequest.id, id), eq(schema.connectionRequest.status, "pending")))
			.returning({
				id: schema.connectionRequest.id,
				status: schema.connectionRequest.status,
			});

		if (!accepted) {
			throw new HTTPException(409, { message: "Connection request already decided" });
		}

		await tx
			.insert(schema.connection)
			.values({
				userAId,
				userBId,
			})
			.onConflictDoNothing({
				target: [schema.connection.userAId, schema.connection.userBId],
			});

		/*
		 * Both directional policies are written on every accept. A null policy means live
		 * defaults, and writing it clears a custom policy left from an earlier connection
		 * between the same people. Tags on the same row are kept.
		 */
		for (const [userId, peerUserId, value] of [
			[request.fromUserId, request.toUserId, request.policy],
			[request.toUserId, request.fromUserId, policy ?? null],
		] as const) {
			const stored = value === null ? null : toJsonb(value);

			await tx
				.insert(schema.connectionPreference)
				.values({ userId, peerUserId, policy: stored })
				.onConflictDoUpdate({
					target: [schema.connectionPreference.userId, schema.connectionPreference.peerUserId],
					set: { policy: stored },
				});
		}

		return accepted;
	});

	return updated;
}

type SendApprovalUpdate = { sendApprovedAt: Date; policy?: ReturnType<typeof toJsonb> };

async function updatePendingRequest(
	id: string,
	status: "pending" | "pending_send_approval",
	update: Partial<SendApprovalUpdate & { sendDeniedAt: Date; rejectedAt: Date }>,
) {
	const [updated] = await db
		.update(schema.connectionRequest)
		.set(update)
		.where(and(eq(schema.connectionRequest.id, id), eq(schema.connectionRequest.status, status)))
		.returning({ id: schema.connectionRequest.id, status: schema.connectionRequest.status });

	if (!updated) throw new HTTPException(409, { message: "Connection request already decided" });

	return updated;
}
