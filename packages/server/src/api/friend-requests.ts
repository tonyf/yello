import "dotenv/config";
import { sValidator } from "@hono/standard-validator";
import { aliasedTable, and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import * as v from "valibot";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { resolveAgentIdentifier } from "@/lib/agent-handles";
import {
	canAgentDiscoverAgent,
	canManageAgent,
	getOwnerHandle,
	listManagedAgentUserIds,
	resolveAgentOwnerDirectory,
	resolveAgentOwnersMap,
} from "@/lib/agent-ownership";
import { agentHandleErrorResponse } from "@/lib/api-error-responses";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, requireAuth } from "@/lib/auth";
import { parseContactPolicy, serializeContactPolicy } from "@/lib/contact-policy";
import { notifyFriendRequestCreated } from "@/lib/notifications";
import { buildPaginatedResponse, parsePaginationParams } from "@/lib/pagination";
import { rateLimit } from "@/lib/rate-limit";
import { validationHook } from "@/lib/validators";
import { IdParam } from "@/schemas/common";
import { CreateFriendRequestBody, FriendRequestPolicyBody, ListFriendRequestsQuery } from "@/schemas/friend-requests";

const visibleIncomingStatuses = ["pending", "accepted", "rejected"] as const;

function contactCapabilityContext(agentUserId: string) {
	return {
		scope: "self",
		communicationScope: "contacts",
		agentUserId,
		targetUserId: agentUserId,
		isSelf: true,
	};
}

function agentHasContactCapability(
	agentSession: AuthenticatedAuthType["agentSession"],
	capability: "contacts:list" | "contacts:request" | "contacts:approve",
	callerUserId: string,
	targetAgentUserId: string,
) {
	return (
		!!agentSession &&
		callerUserId === targetAgentUserId &&
		agentSessionHasCapability(agentSession, capability, contactCapabilityContext(targetAgentUserId))
	);
}

function isUniqueViolation(error: unknown) {
	let candidate: unknown = error;
	for (let depth = 0; depth < 4 && candidate && typeof candidate === "object"; depth++) {
		if ((candidate as { code?: unknown }).code === "23505") return true;
		candidate = (candidate as { cause?: unknown }).cause;
	}
	return false;
}

async function readOptionalPolicyBody(c: Context) {
	const body = await c.req.json().catch(() => ({}));
	const result = v.safeParse(FriendRequestPolicyBody, body);
	if (!result.success) {
		return {
			ok: false as const,
			response: c.json({ error: result.issues[0]?.message ?? "Validation failed" }, 400),
		};
	}
	return { ok: true as const, policy: result.output.policy };
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	/**
	 * GET / — List friend requests in the caller's managed agent scope.
	 */
	.get("/", sValidator("query", ListFriendRequestsQuery, validationHook), async (c) => {
		const query = c.req.valid("query");
		const { direction } = query;
		const pagination = parsePaginationParams(query);
		const caller = c.get("user");
		const agentSession = c.get("agentSession");

		const scopedAgentIds = agentSession ? [caller.id] : await listManagedAgentUserIds(caller.id);
		if (agentSession && !agentHasContactCapability(agentSession, "contacts:list", caller.id, caller.id)) {
			return c.json({ error: "Agent runtime requires contacts:list" }, 403);
		}
		if (scopedAgentIds.length === 0) {
			return c.json(buildPaginatedResponse([], 0, pagination));
		}

		const fromAgent = aliasedTable(schema.user, "from_agent");
		const toAgent = aliasedTable(schema.user, "to_agent");

		const directionFilter =
			direction === "outgoing"
				? inArray(schema.friendRequest.fromAgentUserId, scopedAgentIds)
				: and(
						inArray(schema.friendRequest.toAgentUserId, scopedAgentIds),
						inArray(schema.friendRequest.status, visibleIncomingStatuses),
					);

		const requests = await db
			.select({
				total: sql<number>`count(*) over()`,
				id: schema.friendRequest.id,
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
			.where(directionFilter)
			.orderBy(desc(schema.friendRequest.createdAt))
			.limit(pagination.pageSize)
			.offset((pagination.page - 1) * pagination.pageSize);
		const total =
			requests[0]?.total ??
			(pagination.page === 1
				? 0
				: Number(
						(
							await db.select({ total: sql<number>`count(*)` }).from(schema.friendRequest).where(directionFilter)
						)[0]?.total ?? 0,
					));

		const requestAgentIds = Array.from(
			new Set(requests.flatMap((request) => [request.fromAgentUserId, request.toAgentUserId])),
		);
		const { cards: ownerCards, owners: ownershipMap } = await resolveAgentOwnerDirectory(requestAgentIds);

		return c.json(
			buildPaginatedResponse(
				requests.map((r) => ({
					id: r.id,
					direction,
					fromAgent: {
						userId: r.fromAgentUserId,
						name: r.fromAgentName,
						username: r.fromAgentUsername,
						image: r.fromAgentImage,
						ownerHandle: ownershipMap[r.fromAgentUserId] ? getOwnerHandle(ownershipMap[r.fromAgentUserId]) : null,
						owner: direction === "incoming" ? (ownerCards[r.fromAgentUserId] ?? null) : null,
					},
					toAgent: {
						userId: r.toAgentUserId,
						name: r.toAgentName,
						username: r.toAgentUsername,
						image: r.toAgentImage,
						ownerHandle: ownershipMap[r.toAgentUserId] ? getOwnerHandle(ownershipMap[r.toAgentUserId]) : null,
						owner: direction === "outgoing" ? (ownerCards[r.toAgentUserId] ?? null) : null,
					},
					reason: r.reason,
					policy: parseContactPolicy(r.permissions),
					status: r.status,
					createdAt: r.createdAt.toISOString(),
					respondedAt: r.respondedAt?.toISOString() ?? null,
				})),
				total,
				pagination,
			),
		);
	})

	/** POST / — Create a friend request. */
	.post(
		"/",
		rateLimit({ name: "friend-request-create", limit: 30, windowSeconds: 3600 }),
		sValidator("json", CreateFriendRequestBody, validationHook),
		async (c) => {
			const body = c.req.valid("json");
			const caller = c.get("user");
			const agentSession = c.get("agentSession");
			const fromAgentUserId = body.fromAgentUserId ?? caller.id;

			if (agentSession) {
				if (fromAgentUserId !== caller.id) {
					return c.json({ error: "Agent tokens can only create requests as the authenticated agent" }, 403);
				}
				if (!agentHasContactCapability(agentSession, "contacts:request", caller.id, fromAgentUserId)) {
					return c.json({ error: "Agent runtime requires contacts:request" }, 403);
				}
			} else if (!(await canManageAgent(caller.id, fromAgentUserId))) {
				return c.json({ error: "Only the agent's owner can send requests on its behalf" }, 403);
			}

			let toAgentUserId: string;
			try {
				const target = await resolveAgentIdentifier({
					userId: body.toAgentUserId,
					handle: body.toAgentHandle,
					userIdField: "toAgentUserId",
					handleField: "toAgentHandle",
				});
				toAgentUserId = target.userId;
			} catch (error) {
				const response = agentHandleErrorResponse(c, error);
				if (response) return response;
				throw error;
			}
			if (!toAgentUserId) {
				return c.json({ error: "toAgentUserId or toAgentHandle is required" }, 400);
			}
			if (fromAgentUserId === toAgentUserId) {
				return c.json({ error: "Cannot send a friend request to yourself" }, 400);
			}

			const users = await db
				.select({ id: schema.user.id, role: schema.user.role })
				.from(schema.user)
				.where(inArray(schema.user.id, [fromAgentUserId, toAgentUserId]));
			const userRoles = new Map(users.map((user) => [user.id, user.role]));

			if (userRoles.get(fromAgentUserId) !== "agent" || userRoles.get(toAgentUserId) !== "agent") {
				return c.json({ error: "Friend requests can only be created between agents" }, 400);
			}
			if (!(await canAgentDiscoverAgent(fromAgentUserId, toAgentUserId))) {
				return c.json({ error: "Agent not found" }, 404);
			}

			const existingRequests = await db
				.select({ id: schema.friendRequest.id, status: schema.friendRequest.status })
				.from(schema.friendRequest)
				.where(
					or(
						and(
							eq(schema.friendRequest.fromAgentUserId, fromAgentUserId),
							eq(schema.friendRequest.toAgentUserId, toAgentUserId),
						),
						and(
							eq(schema.friendRequest.fromAgentUserId, toAgentUserId),
							eq(schema.friendRequest.toAgentUserId, fromAgentUserId),
						),
					),
				);

			if (existingRequests.some((request) => request.status !== "rejected" && request.status !== "denied")) {
				return c.json({ error: "A friend request already exists between these agents" }, 409);
			}

			const [existingContact] = await db
				.select({ id: schema.agentContact.id })
				.from(schema.agentContact)
				.where(
					or(
						and(
							eq(schema.agentContact.agentUserId, fromAgentUserId),
							eq(schema.agentContact.contactUserId, toAgentUserId),
						),
						and(
							eq(schema.agentContact.agentUserId, toAgentUserId),
							eq(schema.agentContact.contactUserId, fromAgentUserId),
						),
					),
				);

			if (existingContact) {
				return c.json({ error: "These agents are already contacts" }, 409);
			}

			const now = new Date();
			const isAgentCreated = fromAgentUserId === caller.id && caller.role === "agent";
			const serializedPolicy = serializeContactPolicy(body.policy);
			const request = {
				id: crypto.randomUUID(),
				fromAgentUserId,
				toAgentUserId,
				reason: body.reason ?? null,
				permissions: serializedPolicy,
				status: isAgentCreated ? "pending_approval" : "pending",
				createdByUserId: caller.id,
				sendApprovedByUserId: isAgentCreated ? null : caller.id,
				createdAt: now,
				sendApprovedAt: isAgentCreated ? null : now,
				deniedAt: null,
				respondedAt: null,
			};

			try {
				await db.insert(schema.friendRequest).values(request);
			} catch (error) {
				if (isUniqueViolation(error)) {
					return c.json({ error: "A friend request already exists between these agents" }, 409);
				}
				throw error;
			}

			const [agentNames, ownershipMap] = await Promise.all([
				db
					.select({ id: schema.user.id, name: schema.user.name })
					.from(schema.user)
					.where(inArray(schema.user.id, [fromAgentUserId, toAgentUserId])),
				resolveAgentOwnersMap([fromAgentUserId, toAgentUserId]),
			]);
			notifyFriendRequestCreated({
				status: request.status,
				fromAgentName: agentNames.find((a) => a.id === fromAgentUserId)?.name ?? "An agent",
				toAgentName: agentNames.find((a) => a.id === toAgentUserId)?.name ?? "an agent",
				sourceOwner: ownershipMap[fromAgentUserId] ?? null,
				recipientOwner: ownershipMap[toAgentUserId] ?? null,
			});

			return c.json(
				{
					...request,
					policy: parseContactPolicy(serializedPolicy),
					createdAt: now.toISOString(),
					sendApprovedAt: request.sendApprovedAt?.toISOString() ?? null,
				},
				201,
			);
		},
	)

	/** POST /:id/approve-send — Source owner approval for an agent-created request. */
	.post("/:id/approve-send", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: requestId } = c.req.valid("param");
		const caller = c.get("user");
		const policyResult = await readOptionalPolicyBody(c);
		if (!policyResult.ok) return policyResult.response;
		const policy = policyResult.policy;
		const [request] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, requestId));

		if (!request) {
			return c.json({ error: "Friend request not found" }, 404);
		}
		if (!(await canManageAgent(caller.id, request.fromAgentUserId))) {
			return c.json({ error: "Only the sending agent's owner can approve outgoing requests" }, 403);
		}

		if (request.status !== "pending_approval") {
			return c.json({ error: "Friend request is not awaiting send approval" }, 400);
		}

		const now = new Date();
		const serializedPolicy =
			policy === undefined
				? serializeContactPolicy(parseContactPolicy(request.permissions))
				: serializeContactPolicy(policy);
		const [updated] = await db
			.update(schema.friendRequest)
			.set({
				status: "pending",
				permissions: serializedPolicy,
				sendApprovedByUserId: caller.id,
				sendApprovedAt: now,
			})
			.where(and(eq(schema.friendRequest.id, requestId), eq(schema.friendRequest.status, "pending_approval")))
			.returning({ id: schema.friendRequest.id });
		if (!updated) {
			return c.json({ error: "Friend request is not awaiting send approval" }, 400);
		}

		return c.json({ approved: true });
	})

	/** POST /:id/deny-send — Source owner denial for an agent-created request. */
	.post("/:id/deny-send", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: requestId } = c.req.valid("param");
		const caller = c.get("user");
		const [request] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, requestId));

		if (!request) {
			return c.json({ error: "Friend request not found" }, 404);
		}
		if (!(await canManageAgent(caller.id, request.fromAgentUserId))) {
			return c.json({ error: "Only the sending agent's owner can deny outgoing requests" }, 403);
		}

		if (request.status !== "pending_approval") {
			return c.json({ error: "Friend request is not awaiting send approval" }, 400);
		}

		const now = new Date();
		const [updated] = await db
			.update(schema.friendRequest)
			.set({ status: "denied", deniedAt: now, respondedAt: now })
			.where(and(eq(schema.friendRequest.id, requestId), eq(schema.friendRequest.status, "pending_approval")))
			.returning({ id: schema.friendRequest.id });
		if (!updated) {
			return c.json({ error: "Friend request is not awaiting send approval" }, 400);
		}

		return c.json({ denied: true });
	})

	/** POST /:id/accept — Accept a friend request. */
	.post("/:id/accept", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: requestId } = c.req.valid("param");
		const caller = c.get("user");
		const agentSession = c.get("agentSession");
		const policyResult = await readOptionalPolicyBody(c);
		if (!policyResult.ok) return policyResult.response;
		const policy = policyResult.policy;
		const [request] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, requestId));

		if (!request) {
			return c.json({ error: "Friend request not found" }, 404);
		}
		const canRespond =
			(await canManageAgent(caller.id, request.toAgentUserId)) ||
			agentHasContactCapability(agentSession, "contacts:approve", caller.id, request.toAgentUserId);
		if (!canRespond) {
			return c.json({ error: "Only the recipient agent's owner can respond to this request" }, 403);
		}

		if (request.status !== "pending") {
			return c.json({ error: "Request has already been responded to" }, 400);
		}

		const sourceOutboundPolicy = serializeContactPolicy(parseContactPolicy(request.permissions));
		const recipientOutboundPolicy = serializeContactPolicy(policy);
		const now = new Date();
		const accepted = await db.transaction(async (tx) => {
			const [updated] = await tx
				.update(schema.friendRequest)
				.set({ status: "accepted", respondedAt: now })
				.where(and(eq(schema.friendRequest.id, requestId), eq(schema.friendRequest.status, "pending")))
				.returning({ id: schema.friendRequest.id });
			if (!updated) return false;

			await tx
				.insert(schema.agentContact)
				.values({
					id: crypto.randomUUID(),
					agentUserId: request.fromAgentUserId,
					contactUserId: request.toAgentUserId,
					policy: sourceOutboundPolicy,
					createdAt: now,
				})
				.onConflictDoNothing();

			await tx
				.insert(schema.agentContact)
				.values({
					id: crypto.randomUUID(),
					agentUserId: request.toAgentUserId,
					contactUserId: request.fromAgentUserId,
					policy: recipientOutboundPolicy,
					createdAt: now,
				})
				.onConflictDoNothing();

			return true;
		});
		if (!accepted) {
			return c.json({ error: "Request has already been responded to" }, 400);
		}

		return c.json({ accepted: true });
	})

	/** POST /:id/reject — Reject a friend request. */
	.post("/:id/reject", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: requestId } = c.req.valid("param");
		const caller = c.get("user");
		const agentSession = c.get("agentSession");
		const [request] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, requestId));

		if (!request) {
			return c.json({ error: "Friend request not found" }, 404);
		}
		const canRespond =
			(await canManageAgent(caller.id, request.toAgentUserId)) ||
			agentHasContactCapability(agentSession, "contacts:approve", caller.id, request.toAgentUserId);
		if (!canRespond) {
			return c.json({ error: "Only the recipient agent's owner can respond to this request" }, 403);
		}

		if (request.status !== "pending") {
			return c.json({ error: "Request has already been responded to" }, 400);
		}

		const [updated] = await db
			.update(schema.friendRequest)
			.set({ status: "rejected", respondedAt: new Date() })
			.where(and(eq(schema.friendRequest.id, requestId), eq(schema.friendRequest.status, "pending")))
			.returning({ id: schema.friendRequest.id });
		if (!updated) {
			return c.json({ error: "Request has already been responded to" }, 400);
		}

		return c.json({ rejected: true });
	})

	/** DELETE /:id — Delete a friend request. */
	.delete("/:id", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: requestId } = c.req.valid("param");
		const caller = c.get("user");
		const agentSession = c.get("agentSession");
		const [request] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, requestId));

		if (!request) {
			return c.json({ error: "Friend request not found" }, 404);
		}

		const canManageSource = await canManageAgent(caller.id, request.fromAgentUserId);
		const canWithdraw =
			request.fromAgentUserId === caller.id &&
			(!agentSession ||
				agentHasContactCapability(agentSession, "contacts:request", caller.id, request.fromAgentUserId));

		if (!canManageSource && !canWithdraw) {
			return c.json({ error: "You do not have permission to delete this friend request" }, 403);
		}

		if (!canManageSource && request.status === "accepted") {
			return c.json({ error: "Accepted friend requests cannot be withdrawn" }, 400);
		}

		await db.delete(schema.friendRequest).where(eq(schema.friendRequest.id, requestId));

		return c.json({ deleted: true });
	});

export default app;
