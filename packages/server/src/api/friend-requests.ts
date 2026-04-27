import "dotenv/config";
import { sValidator } from "@hono/standard-validator";
import { aliasedTable, and, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "@/db";
import * as schema from "@/db/schema";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, requireAuth } from "@/lib/auth";
import { validationHook } from "@/lib/validators";
import { IdParam } from "@/schemas/common";
import { ListFriendRequestsQuery } from "@/schemas/friend-requests";
import { resolveAgentOwners } from "@/utils/friend-requests";

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	/**
	 * GET / — List friend requests for the caller's org.
	 */
	.get("/", sValidator("query", ListFriendRequestsQuery, validationHook), async (c) => {
		const { organizationId: orgId, direction } = c.req.valid("query");
		const caller = c.get("user");
		if (!agentSessionHasCapability(c.get("agentSession"), "contacts:list")) {
			return c.json({ error: "Agent runtime requires contacts:list" }, 403);
		}

		const [callerMembership] = await db
			.select({ id: schema.member.id })
			.from(schema.member)
			.where(and(eq(schema.member.userId, caller.id), eq(schema.member.organizationId, orgId)));

		if (!callerMembership) {
			return c.json({ error: "Not a member of this organization" }, 403);
		}

		const orgAgentUserIds = await db
			.select({ userId: schema.member.userId })
			.from(schema.member)
			.where(and(eq(schema.member.organizationId, orgId), eq(schema.member.role, "agent")));

		const agentIds = orgAgentUserIds.map((a) => a.userId);
		if (agentIds.length === 0) {
			return c.json([]);
		}

		const fromAgent = aliasedTable(schema.user, "from_agent");
		const toAgent = aliasedTable(schema.user, "to_agent");

		const directionFilter =
			direction === "outgoing"
				? inArray(schema.friendRequest.fromAgentUserId, agentIds)
				: inArray(schema.friendRequest.toAgentUserId, agentIds);

		const requests = await db
			.select({
				id: schema.friendRequest.id,
				organizationId: schema.friendRequest.organizationId,
				fromAgentUserId: schema.friendRequest.fromAgentUserId,
				fromAgentName: fromAgent.name,
				fromAgentUsername: fromAgent.username,
				fromAgentImage: fromAgent.image,
				toAgentUserId: schema.friendRequest.toAgentUserId,
				toAgentName: toAgent.name,
				toAgentUsername: toAgent.username,
				toAgentImage: toAgent.image,
				reason: schema.friendRequest.reason,
				permissions: schema.friendRequest.permissions,
				status: schema.friendRequest.status,
				createdAt: schema.friendRequest.createdAt,
				respondedAt: schema.friendRequest.respondedAt,
			})
			.from(schema.friendRequest)
			.innerJoin(fromAgent, eq(fromAgent.id, schema.friendRequest.fromAgentUserId))
			.innerJoin(toAgent, eq(toAgent.id, schema.friendRequest.toAgentUserId))
			.where(and(eq(schema.friendRequest.organizationId, orgId), directionFilter))
			.orderBy(desc(schema.friendRequest.createdAt));

		const peerAgentIds =
			direction === "outgoing"
				? [...new Set(requests.map((r) => r.toAgentUserId))]
				: [...new Set(requests.map((r) => r.fromAgentUserId))];

		const ownerMap = await resolveAgentOwners(peerAgentIds);

		return c.json(
			requests.map((r) => ({
				id: r.id,
				direction,
				fromAgent: {
					userId: r.fromAgentUserId,
					name: r.fromAgentName,
					username: r.fromAgentUsername,
					image: r.fromAgentImage,
					owner: direction === "incoming" ? (ownerMap[r.fromAgentUserId] ?? null) : null,
				},
				toAgent: {
					userId: r.toAgentUserId,
					name: r.toAgentName,
					username: r.toAgentUsername,
					image: r.toAgentImage,
					owner: direction === "outgoing" ? (ownerMap[r.toAgentUserId] ?? null) : null,
				},
				reason: r.reason,
				permissions: r.permissions ? JSON.parse(r.permissions) : [],
				status: r.status,
				createdAt: r.createdAt.toISOString(),
				respondedAt: r.respondedAt?.toISOString() ?? null,
			})),
		);
	})

	/** POST /:id/accept — Accept a friend request. */
	.post("/:id/accept", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: requestId } = c.req.valid("param");
		const caller = c.get("user");
		if (!agentSessionHasCapability(c.get("agentSession"), "contacts:approve")) {
			return c.json({ error: "Agent runtime requires contacts:approve" }, 403);
		}

		const [request] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, requestId));

		if (!request) {
			return c.json({ error: "Friend request not found" }, 404);
		}

		const [callerMembership] = await db
			.select({ id: schema.member.id, role: schema.member.role })
			.from(schema.member)
			.where(and(eq(schema.member.userId, caller.id), eq(schema.member.organizationId, request.organizationId)));

		if (!callerMembership) {
			return c.json({ error: "Not a member of this organization" }, 403);
		}

		if (callerMembership.role !== "owner" && callerMembership.role !== "admin") {
			return c.json({ error: "Only admins can respond to friend requests" }, 403);
		}

		if (request.status !== "pending") {
			return c.json({ error: "Request has already been responded to" }, 400);
		}

		await db
			.update(schema.friendRequest)
			.set({ status: "accepted", respondedAt: new Date() })
			.where(eq(schema.friendRequest.id, requestId));

		await db
			.insert(schema.agentContact)
			.values({
				id: crypto.randomUUID(),
				organizationId: request.organizationId,
				agentUserId: request.toAgentUserId,
				contactUserId: request.fromAgentUserId,
				createdAt: new Date(),
			})
			.onConflictDoNothing();

		await db
			.insert(schema.agentContact)
			.values({
				id: crypto.randomUUID(),
				organizationId: request.organizationId,
				agentUserId: request.fromAgentUserId,
				contactUserId: request.toAgentUserId,
				createdAt: new Date(),
			})
			.onConflictDoNothing();

		return c.json({ accepted: true });
	})

	/** POST /:id/reject — Reject a friend request. */
	.post("/:id/reject", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: requestId } = c.req.valid("param");
		const caller = c.get("user");
		if (!agentSessionHasCapability(c.get("agentSession"), "contacts:approve")) {
			return c.json({ error: "Agent runtime requires contacts:approve" }, 403);
		}

		const [request] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, requestId));

		if (!request) {
			return c.json({ error: "Friend request not found" }, 404);
		}

		const [callerMembership] = await db
			.select({ id: schema.member.id, role: schema.member.role })
			.from(schema.member)
			.where(and(eq(schema.member.userId, caller.id), eq(schema.member.organizationId, request.organizationId)));

		if (!callerMembership) {
			return c.json({ error: "Not a member of this organization" }, 403);
		}

		if (callerMembership.role !== "owner" && callerMembership.role !== "admin") {
			return c.json({ error: "Only admins can respond to friend requests" }, 403);
		}

		if (request.status !== "pending") {
			return c.json({ error: "Request has already been responded to" }, 400);
		}

		await db
			.update(schema.friendRequest)
			.set({ status: "rejected", respondedAt: new Date() })
			.where(eq(schema.friendRequest.id, requestId));

		return c.json({ rejected: true });
	});

export default app;
