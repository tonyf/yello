import { db } from "@server/db";
import { toJsonb } from "@server/db/jsonb";
import * as schema from "@server/db/schema";
import { canViewResource } from "@server/features/agents/visibility";
import { loadVisibilityContext } from "@server/features/agents/visibility-context";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgentCapability, requireAuth, requireHuman } from "@server/features/auth";
import { lockConnectionPair } from "@server/features/connections/access";
import {
	ConnectionEligibilityBody,
	ConnectionEligibilityResponse,
	ConnectionListQuery,
	ConnectionListResponse,
	ConnectionPeerParams,
	ConnectionPreferenceBody,
	ConnectionPreferenceResponse,
	ConnectionRemoveResponse,
} from "@server/schemas/connections";
import { and, desc, eq, exists, ilike, inArray, ne, or, sql } from "drizzle-orm";
import { alias, union } from "drizzle-orm/pg-core";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import connectionRequests from "./connection-requests";

async function canManagePeerPreferences(userId: string, peerUserId: string, activeOrganizationId: string | null) {
	const [userAId, userBId] = userId < peerUserId ? [userId, peerUserId] : [peerUserId, userId];

	const [directConnection] = await db
		.select({ id: schema.connection.id })
		.from(schema.connection)
		.where(and(eq(schema.connection.userAId, userAId), eq(schema.connection.userBId, userBId)))
		.limit(1);

	if (directConnection) return true;

	if (activeOrganizationId === null) return false;

	const [peerMembership] = await db
		.select({ id: schema.member.id })
		.from(schema.member)
		.where(and(eq(schema.member.organizationId, activeOrganizationId), eq(schema.member.userId, peerUserId)))
		.limit(1);

	return peerMembership !== undefined;
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	/**
	 * List connected people.
	 *
	 * A peer may be connected through:
	 * - an explicit connection
	 * - the active organization
	 * - both
	 *
	 * Each peer is returned at most once.
	 */
	.get(
		"/",
		requireAgentCapability("connections:list"),
		describeRoute({
			description:
				"List people connected to the caller through an explicit connection or shared active organization.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ConnectionListResponse),
						},
					},
				},
			},
		}),
		validator("query", ConnectionListQuery),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const activeOrganizationId = c.get("activeOrganizationId");

			const { q, page, pageSize, sourceAgentId, scope } = c.req.valid("query");

			const userId = agent?.userId ?? user.id;

			if (agent && sourceAgentId && sourceAgentId !== agent.id) {
				return c.json({ error: "Source agent not found" }, 404);
			}

			const sourceAgent = sourceAgentId
				? await db.query.agentProfile.findFirst({
						where: { id: { eq: sourceAgentId }, userId: { eq: userId } },
						columns: { id: true, userId: true, organizationId: true, visibility: true },
					})
				: null;

			if (sourceAgentId && !sourceAgent) return c.json({ error: "Source agent not found" }, 404);

			/*
			 * Explicit connections for this user.
			 */
			const directConnections = db
				.select({
					peerUserId: sql<string>`
						CASE
							WHEN ${schema.connection.userAId} = ${userId}
								THEN ${schema.connection.userBId}
							ELSE ${schema.connection.userAId}
						END
					`.as("peer_user_id"),

					connectionId: schema.connection.id,
					createdAt: schema.connection.createdAt,
				})
				.from(schema.connection)
				.where(or(eq(schema.connection.userAId, userId), eq(schema.connection.userBId, userId)))
				.as("direct_connections");

			/*
			 * Organization connections.
			 *
			 * Direct-only reads and reads without an active organization deliberately
			 * return zero rows here. This also keeps organization join dates out of
			 * direct connection ordering and pagination.
			 */
			const organizationConnections = db
				.select({
					peerUserId: schema.member.userId,
					organizationId: schema.member.organizationId,
					organizationRole: schema.member.role,
					createdAt: schema.member.createdAt,
				})
				.from(schema.member)
				.where(
					scope !== "direct" && activeOrganizationId !== null
						? and(eq(schema.member.organizationId, activeOrganizationId), ne(schema.member.userId, userId))
						: sql`false`,
				)
				.as("organization_connections");

			/*
			 * UNION rather than UNION ALL is intentional:
			 * someone who is both a direct connection and an organization
			 * member should only appear once.
			 */
			const connectedPeers = union(
				db
					.select({
						peerUserId: directConnections.peerUserId,
					})
					.from(directConnections),

				db
					.select({
						peerUserId: organizationConnections.peerUserId,
					})
					.from(organizationConnections),
			).as("connected_peers");

			const peer = alias(schema.user, "peer");
			const callerMembership = alias(schema.member, "caller_membership");
			const peerMembership = alias(schema.member, "peer_membership");

			/*
			 * Fetch pageSize + 1 so hasMore can be determined without a
			 * separate COUNT query.
			 */
			const results = await db
				.select({
					connectionId: directConnections.connectionId,
					organizationId: organizationConnections.organizationId,
					organizationRole: organizationConnections.organizationRole,
					hasSharedOrganization: exists(
						db
							.select({ id: callerMembership.id })
							.from(callerMembership)
							.innerJoin(peerMembership, eq(peerMembership.organizationId, callerMembership.organizationId))
							.where(
								and(eq(callerMembership.userId, userId), eq(peerMembership.userId, connectedPeers.peerUserId)),
							),
					),

					/*
					 * If both relationship types exist, use the most recent
					 * relationship timestamp for ordering.
					 *
					 * PostgreSQL GREATEST ignores a NULL argument when the
					 * other argument is non-NULL.
					 */
					createdAt: sql<Date>`
						GREATEST(
							${directConnections.createdAt},
							${organizationConnections.createdAt}
						)
					`
						.mapWith(schema.connection.createdAt)
						.as("created_at"),

					peer: {
						id: peer.id,
						name: peer.name,
						image: peer.image,
						username: peer.username,
						displayUsername: peer.displayUsername,
						public: peer.public,
					},
				})
				.from(connectedPeers)
				.innerJoin(peer, eq(peer.id, connectedPeers.peerUserId))
				.leftJoin(directConnections, eq(directConnections.peerUserId, connectedPeers.peerUserId))
				.leftJoin(organizationConnections, eq(organizationConnections.peerUserId, connectedPeers.peerUserId))
				.where(q ? ilike(peer.username, `%${q}%`) : undefined)
				.orderBy(desc(sql`created_at`), desc(peer.id))
				.offset((page - 1) * pageSize)
				.limit(pageSize + 1);

			const hasMore = results.length > pageSize;
			const connections = results.slice(0, pageSize);

			const visibilityContext = sourceAgent
				? await loadVisibilityContext([sourceAgent.userId, ...connections.map(({ peer }) => peer.id)])
				: null;

			return c.json({
				data: connections.map((connection) => ({
					...connection,
					canStartCrossOwnerChat:
						sourceAgent && visibilityContext
							? canViewResource(visibilityContext, connection.peer.id, sourceAgent)
							: false,
				})),
				pagination: {
					page,
					pageSize,
					hasMore,
				},
			});
		},
	)

	.post(
		"/eligibility",
		requireHuman,
		describeRoute({
			description: "Evaluate chat eligibility for an exact set of currently connected people.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(ConnectionEligibilityResponse) } },
				},
			},
		}),
		validator("json", ConnectionEligibilityBody),
		async (c) => {
			const user = c.get("user");
			const activeOrganizationId = c.get("activeOrganizationId");
			const { sourceAgentId, peerUserIds } = c.req.valid("json");

			const sourceAgent = await db.query.agentProfile.findFirst({
				where: { id: { eq: sourceAgentId }, userId: { eq: user.id } },
				columns: { id: true, userId: true, organizationId: true, visibility: true },
			});

			if (!sourceAgent) return c.json({ error: "Source agent not found" }, 404);

			const direct = alias(schema.connection, "eligibility_direct_connection");
			const viewerMember = alias(schema.member, "eligibility_viewer_member");
			const peerMember = alias(schema.member, "eligibility_peer_member");

			const connectedPeerIds = await db
				.select({ id: schema.user.id })
				.from(schema.user)
				.where(
					and(
						inArray(schema.user.id, peerUserIds),
						or(
							exists(
								db
									.select({ id: direct.id })
									.from(direct)
									.where(
										or(
											and(eq(direct.userAId, user.id), eq(direct.userBId, schema.user.id)),
											and(eq(direct.userBId, user.id), eq(direct.userAId, schema.user.id)),
										),
									),
							),
							activeOrganizationId
								? exists(
										db
											.select({ userId: peerMember.userId })
											.from(viewerMember)
											.innerJoin(
												peerMember,
												and(
													eq(peerMember.organizationId, viewerMember.organizationId),
													eq(peerMember.userId, schema.user.id),
												),
											)
											.where(
												and(
													eq(viewerMember.userId, user.id),
													eq(viewerMember.organizationId, activeOrganizationId),
												),
											),
									)
								: undefined,
						),
					),
				);

			if (connectedPeerIds.length !== peerUserIds.length) {
				return c.json({ error: "One or more peers are not connected" }, 403);
			}

			const visibilityContext = await loadVisibilityContext([sourceAgent.userId, ...peerUserIds]);

			return c.json({
				data: peerUserIds.map((peerUserId) => ({
					peerUserId,
					canStartCrossOwnerChat: canViewResource(visibilityContext, peerUserId, sourceAgent),
				})),
			});
		},
	)

	/**
	 * Read this user's private preferences for a connected person.
	 */
	.get(
		"/:peerUserId/preferences",
		requireHuman,
		describeRoute({
			description: "Get this user's private tags and outbound PII defaults for a connected person.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ConnectionPreferenceResponse),
						},
					},
				},
			},
		}),
		validator("param", ConnectionPeerParams),
		async (c) => {
			const user = c.get("user");
			const activeOrganizationId = c.get("activeOrganizationId");
			const { peerUserId } = c.req.valid("param");

			if (peerUserId === user.id || !(await canManagePeerPreferences(user.id, peerUserId, activeOrganizationId))) {
				return c.json({ error: "User is not connected" }, 404);
			}

			const preference = await db.query.connectionPreference.findFirst({
				where: {
					userId: { eq: user.id },
					peerUserId: { eq: peerUserId },
				},
				columns: {
					peerUserId: true,
					tags: true,
					policy: true,
				},
			});

			return c.json({
				peerUserId,
				tags: preference?.tags ?? [],
				policy: preference?.policy ?? null,
			});
		},
	)

	/**
	 * Replace per-peer preferences.
	 */
	.patch(
		"/:peerUserId",
		requireHuman,
		describeRoute({
			description: "Replace this user's private tags or outbound PII default for a connected person.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ConnectionPreferenceResponse),
						},
					},
				},
			},
		}),
		validator("param", ConnectionPeerParams),
		validator("json", ConnectionPreferenceBody),
		async (c) => {
			const user = c.get("user");
			const activeOrganizationId = c.get("activeOrganizationId");

			const { peerUserId } = c.req.valid("param");
			const { tags, policy } = c.req.valid("json");

			if (peerUserId === user.id) {
				return c.json({ error: "Cannot update preferences for yourself" }, 400);
			}

			if (!(await canManagePeerPreferences(user.id, peerUserId, activeOrganizationId))) {
				return c.json({ error: "User is not connected" }, 404);
			}

			const encodedPolicy = policy === null || policy === undefined ? policy : toJsonb(policy);

			const values = {
				userId: user.id,
				peerUserId,
				policy: encodedPolicy,
				tags,
			};

			const [preference] = await db
				.insert(schema.connectionPreference)
				.values(values)
				.onConflictDoUpdate({
					target: [schema.connectionPreference.userId, schema.connectionPreference.peerUserId],
					set: {
						policy: encodedPolicy,
						tags,
					},
				})
				.returning({
					peerUserId: schema.connectionPreference.peerUserId,
					tags: schema.connectionPreference.tags,
					policy: schema.connectionPreference.policy,
				});

			return c.json(
				{
					peerUserId: preference.peerUserId,
					tags: preference.tags ?? [],
					policy: preference.policy,
				},
				200,
			);
		},
	)

	/**
	 * Remove only the explicit connection.
	 *
	 * An organization relationship, if present, is unaffected.
	 */
	.delete(
		"/:peerUserId",
		requireHuman,
		describeRoute({
			description:
				"Remove the explicit connection edge with a peer. Shared organization membership may keep them connected.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ConnectionRemoveResponse),
						},
					},
				},
			},
		}),
		validator("param", ConnectionPeerParams),
		async (c) => {
			const user = c.get("user");
			const { peerUserId } = c.req.valid("param");

			if (peerUserId === user.id) {
				return c.json({ error: "Cannot remove a connection to yourself" }, 400);
			}

			const [userAId, userBId] = user.id < peerUserId ? [user.id, peerUserId] : [peerUserId, user.id];

			// The pair lock orders removal against a connect-link accept reporting the edge as present.
			const [deletedConnection] = await db.transaction(async (tx) => {
				await lockConnectionPair(tx, user.id, peerUserId);

				return tx
					.delete(schema.connection)
					.where(and(eq(schema.connection.userAId, userAId), eq(schema.connection.userBId, userBId)))
					.returning({
						id: schema.connection.id,
					});
			});

			if (!deletedConnection) {
				return c.json({ error: "Connection not found" }, 404);
			}

			return c.json(
				{
					connectionId: deletedConnection.id,
					peerUserId,
				},
				200,
			);
		},
	)

	.route("/requests", connectionRequests);

export default app;
