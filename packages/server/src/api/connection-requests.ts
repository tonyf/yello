import { db } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import * as schema from "@server/db/schema";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgentCapability, requireAuth, requireHuman } from "@server/features/auth";
import { rateLimit } from "@server/infra/rate-limit";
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
import { and, eq, inArray, ne } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";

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
			const { direction, page, pageSize, scope, status } = c.req.valid("query");
			const activeStatuses: ("pending" | "pending_send_approval")[] =
				direction === "incoming" ? ["pending"] : ["pending_send_approval", "pending"];
			const statusFilter = status ? { eq: status } : scope === "active" ? { in: activeStatuses } : undefined;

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
				where:
					direction === "incoming"
						? {
								toUserId: { eq: user.id },
								...(statusFilter ? { status: statusFilter } : {}),
							}
						: {
								fromUserId: { eq: user.id },
								...(statusFilter ? { status: statusFilter } : {}),
							},
				orderBy: {
					createdAt: "desc",
					id: "desc",
				},
				offset: (page - 1) * pageSize,
				limit: pageSize + 1,
			});

			return c.json({
				data: rows.slice(0, pageSize).map((row) => {
					if (direction === "outgoing") {
						return { ...row, direction };
					}

					/*
					 * The policy contains the sender's private outbound instructions. Keep it
					 * for acceptance and the sender's workflow, but never serialize it to the
					 * recipient.
					 */
					const { policy: _senderPolicy, ...incomingRequest } = row;
					return { ...incomingRequest, direction };
				}),
				pagination: {
					page,
					pageSize,
					hasMore: rows.length > pageSize,
				},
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
		requireAgentCapability("connections:request"),
		describeRoute({
			description: "Create a connection request to a user by exact username.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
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

			const existingConnection = await db.query.connection.findFirst({
				where: {
					userAId: {
						eq: userAId,
					},
					userBId: {
						eq: userBId,
					},
				},
				columns: {
					id: true,
				},
			});

			if (existingConnection) {
				return c.json(
					{
						error: "Connection already exists",
						code: "already_connected",
					},
					409,
				);
			}

			/*
			 * Human-created requests are immediately approved for sending.
			 *
			 * Agent-created requests remain pending_send_approval until the
			 * user approves them.
			 */
			const [request] = await db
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

			if (!request) {
				return c.json(
					{
						error: "A connection request is already pending",
						code: "pending_connection_request",
					},
					409,
				);
			}

			return c.json(request, 201);
		},
	)

	.patch(
		"/:id",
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

			const now = new Date();

			/*
			 * Sender approves an agent-proposed request.
			 */
			if (action === "approve_send") {
				if (request.fromUserId !== user.id || request.status !== "pending_send_approval") {
					return c.json({ error: "Invalid request action" }, 400);
				}

				const [updated] = await db
					.update(schema.connectionRequest)
					.set({
						sendApprovedAt: now,
						...(policy !== undefined ? { policy: toJsonb(policy) } : {}),
					})
					.where(eq(schema.connectionRequest.id, id))
					.returning({
						id: schema.connectionRequest.id,
						status: schema.connectionRequest.status,
					});

				return c.json(updated, 200);
			}

			/*
			 * Sender denies an agent-proposed request.
			 */
			if (action === "deny_send") {
				if (request.fromUserId !== user.id || request.status !== "pending_send_approval") {
					return c.json({ error: "Invalid request action" }, 400);
				}

				if (policy !== undefined) {
					return c.json(
						{
							error: "A policy cannot be attached when denying a request",
						},
						400,
					);
				}

				const [updated] = await db
					.update(schema.connectionRequest)
					.set({
						sendDeniedAt: now,
					})
					.where(eq(schema.connectionRequest.id, id))
					.returning({
						id: schema.connectionRequest.id,
						status: schema.connectionRequest.status,
					});

				return c.json(updated, 200);
			}

			/*
			 * Recipient rejects an incoming request.
			 */
			if (action === "reject") {
				if (request.toUserId !== user.id || request.status !== "pending") {
					return c.json({ error: "Invalid request action" }, 400);
				}

				if (policy !== undefined) {
					return c.json(
						{
							error: "A policy cannot be attached when rejecting a request",
						},
						400,
					);
				}

				const [updated] = await db
					.update(schema.connectionRequest)
					.set({
						rejectedAt: now,
					})
					.where(eq(schema.connectionRequest.id, id))
					.returning({
						id: schema.connectionRequest.id,
						status: schema.connectionRequest.status,
					});

				return c.json(updated, 200);
			}

			/*
			 * Recipient accepts an incoming request.
			 *
			 * The request transition, connection creation, and both
			 * directional connection preferences are committed atomically.
			 */
			if (action === "accept") {
				if (request.toUserId !== user.id || request.status !== "pending") {
					return c.json({ error: "Invalid request action" }, 400);
				}

				const [userAId, userBId] =
					request.fromUserId < request.toUserId
						? [request.fromUserId, request.toUserId]
						: [request.toUserId, request.fromUserId];

				const updated = await db.transaction(async (tx) => {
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
						tx.rollback();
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
					 * Sender -> recipient policy.
					 */
					if (request.policy !== null) {
						await tx
							.insert(schema.connectionPreference)
							.values({
								userId: request.fromUserId,
								peerUserId: request.toUserId,
								policy: toJsonb(request.policy),
							})
							.onConflictDoUpdate({
								target: [schema.connectionPreference.userId, schema.connectionPreference.peerUserId],
								set: {
									policy: toJsonb(request.policy),
								},
							});
					}

					/*
					 * Recipient -> sender policy.
					 */
					if (policy !== undefined) {
						await tx
							.insert(schema.connectionPreference)
							.values({
								userId: request.toUserId,
								peerUserId: request.fromUserId,
								policy: toJsonb(policy),
							})
							.onConflictDoUpdate({
								target: [schema.connectionPreference.userId, schema.connectionPreference.peerUserId],
								set: {
									policy: toJsonb(policy),
								},
							});
					}

					return accepted;
				});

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
