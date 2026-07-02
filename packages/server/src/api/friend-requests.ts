import "dotenv/config";
import { sValidator } from "@hono/standard-validator";
import { aliasedTable, and, desc, eq, inArray, or } from "drizzle-orm";
import { type Context, Hono } from "hono";
import * as v from "valibot";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { resolveAgentIdentifier } from "@/lib/agent-handles";
import { resolveAgentOwners } from "@/lib/agent-owners";
import { agentHandleErrorResponse } from "@/lib/api-error-responses";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, requireAgentCapability, requireAuth } from "@/lib/auth";
import { isOrgAdmin, requireOrgAdmin } from "@/lib/authorization";
import { parseContactPolicy, serializeContactPolicy } from "@/lib/contact-policy";
import { notifyFriendRequestCreated } from "@/lib/notifications";
import { rateLimit } from "@/lib/rate-limit";
import { validationHook } from "@/lib/validators";
import { IdParam } from "@/schemas/common";
import { CreateFriendRequestBody, FriendRequestPolicyBody, ListFriendRequestsQuery } from "@/schemas/friend-requests";

const visibleIncomingStatuses = ["pending", "accepted", "rejected"] as const;

async function getRecipientOrganizationId(agentUserId: string) {
	const [membership] = await db
		.select({ organizationId: schema.member.organizationId })
		.from(schema.member)
		.where(and(eq(schema.member.userId, agentUserId), eq(schema.member.role, "agent")));

	return membership?.organizationId ?? null;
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
	 * GET / — List friend requests for the caller's org.
	 */
	.get("/", sValidator("query", ListFriendRequestsQuery, validationHook), async (c) => {
		const { organizationId: orgId, direction } = c.req.valid("query");
		const caller = c.get("user");
		if (
			!agentSessionHasCapability(c.get("agentSession"), "contacts:list", {
				organizationId: orgId,
				scope: "organization",
			})
		) {
			return c.json({ error: "Agent runtime requires contacts:list" }, 403);
		}

		const [callerMembership] = await db
			.select({ id: schema.member.id })
			.from(schema.member)
			.where(and(eq(schema.member.userId, caller.id), eq(schema.member.organizationId, orgId)));

		if (!callerMembership) {
			return c.json({ error: "You can only view requests for your own agents" }, 403);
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
				? and(
						eq(schema.friendRequest.organizationId, orgId),
						inArray(schema.friendRequest.fromAgentUserId, agentIds),
					)
				: and(
						inArray(schema.friendRequest.toAgentUserId, agentIds),
						inArray(schema.friendRequest.status, visibleIncomingStatuses),
					);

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
			.where(directionFilter)
			.orderBy(desc(schema.friendRequest.createdAt));

		const peerAgentIds =
			direction === "outgoing"
				? Array.from(new Set(requests.map((r) => r.toAgentUserId)))
				: Array.from(new Set(requests.map((r) => r.fromAgentUserId)));

		const ownerMap = await resolveAgentOwners(peerAgentIds);
		const requestAgentIds = Array.from(
			new Set(requests.flatMap((request) => [request.fromAgentUserId, request.toAgentUserId])),
		);
		const agentOrgRows =
			requestAgentIds.length > 0
				? await db
						.select({
							userId: schema.member.userId,
							slug: schema.organization.slug,
						})
						.from(schema.member)
						.innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
						.where(and(inArray(schema.member.userId, requestAgentIds), eq(schema.member.role, "agent")))
				: [];
		const agentOrgSlugs = new Map(agentOrgRows.map((row) => [row.userId, row.slug]));

		return c.json(
			requests.map((r) => ({
				id: r.id,
				direction,
				fromAgent: {
					userId: r.fromAgentUserId,
					name: r.fromAgentName,
					username: r.fromAgentUsername,
					image: r.fromAgentImage,
					organizationSlug: agentOrgSlugs.get(r.fromAgentUserId) ?? null,
					owner: direction === "incoming" ? (ownerMap[r.fromAgentUserId] ?? null) : null,
				},
				toAgent: {
					userId: r.toAgentUserId,
					name: r.toAgentName,
					username: r.toAgentUsername,
					image: r.toAgentImage,
					organizationSlug: agentOrgSlugs.get(r.toAgentUserId) ?? null,
					owner: direction === "outgoing" ? (ownerMap[r.toAgentUserId] ?? null) : null,
				},
				reason: r.reason,
				policy: parseContactPolicy(r.permissions),
				status: r.status,
				createdAt: r.createdAt.toISOString(),
				respondedAt: r.respondedAt?.toISOString() ?? null,
			})),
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
			if (agentSession) {
				const capabilityError = requireAgentCapability(c, "contacts:request", {
					organizationId: body.organizationId,
					scope: "organization",
					communicationScope: "contacts",
				});
				if (capabilityError) return capabilityError;
			}

			const fromAgentUserId = body.fromAgentUserId ?? caller.id;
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
			if (agentSession && fromAgentUserId !== caller.id) {
				return c.json({ error: "Agent tokens can only create requests as the authenticated agent" }, 403);
			}
			if (
				!agentSession &&
				fromAgentUserId !== caller.id &&
				!(await requireOrgAdmin(caller.id, body.organizationId))
			) {
				return c.json({ error: "Only the agent's owner can send requests on its behalf" }, 403);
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

			const [fromAgentMembership] = await db
				.select({ id: schema.member.id })
				.from(schema.member)
				.where(
					and(
						eq(schema.member.organizationId, body.organizationId),
						eq(schema.member.role, "agent"),
						eq(schema.member.userId, fromAgentUserId),
					),
				);

			if (!fromAgentMembership) {
				return c.json({ error: "The requesting agent must be one of your agents" }, 400);
			}

			const existingRequests = await db
				.select({ id: schema.friendRequest.id, status: schema.friendRequest.status })
				.from(schema.friendRequest)
				.where(
					and(
						eq(schema.friendRequest.organizationId, body.organizationId),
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
					),
				);

			if (existingRequests.some((request) => request.status !== "rejected" && request.status !== "denied")) {
				return c.json({ error: "A friend request already exists between these agents" }, 409);
			}

			const [existingContact] = await db
				.select({ id: schema.agentContact.id })
				.from(schema.agentContact)
				.where(
					and(
						eq(schema.agentContact.organizationId, body.organizationId),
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
				organizationId: body.organizationId,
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

			await db.insert(schema.friendRequest).values(request);

			const agentNames = await db
				.select({ id: schema.user.id, name: schema.user.name })
				.from(schema.user)
				.where(inArray(schema.user.id, [fromAgentUserId, toAgentUserId]));
			notifyFriendRequestCreated({
				status: request.status,
				fromAgentName: agentNames.find((a) => a.id === fromAgentUserId)?.name ?? "An agent",
				toAgentName: agentNames.find((a) => a.id === toAgentUserId)?.name ?? "an agent",
				sourceOrganizationId: body.organizationId,
				recipientOrganizationId: await getRecipientOrganizationId(toAgentUserId),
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

	/** POST /:id/approve-send — Source org approval for an agent-created request. */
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
		if (
			!agentSessionHasCapability(c.get("agentSession"), "contacts:approve", {
				organizationId: request.organizationId,
				scope: "organization",
				communicationScope: "contacts",
			})
		) {
			return c.json({ error: "Agent runtime requires contacts:approve" }, 403);
		}

		if (!(await requireOrgAdmin(caller.id, request.organizationId))) {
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
		await db
			.update(schema.friendRequest)
			.set({
				status: "pending",
				permissions: serializedPolicy,
				sendApprovedByUserId: caller.id,
				sendApprovedAt: now,
			})
			.where(eq(schema.friendRequest.id, requestId));

		return c.json({ approved: true });
	})

	/** POST /:id/deny-send — Source org denial for an agent-created request. */
	.post("/:id/deny-send", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: requestId } = c.req.valid("param");
		const caller = c.get("user");
		const [request] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, requestId));

		if (!request) {
			return c.json({ error: "Friend request not found" }, 404);
		}
		if (
			!agentSessionHasCapability(c.get("agentSession"), "contacts:approve", {
				organizationId: request.organizationId,
				scope: "organization",
				communicationScope: "contacts",
			})
		) {
			return c.json({ error: "Agent runtime requires contacts:approve" }, 403);
		}

		if (!(await requireOrgAdmin(caller.id, request.organizationId))) {
			return c.json({ error: "Only the sending agent's owner can deny outgoing requests" }, 403);
		}

		if (request.status !== "pending_approval") {
			return c.json({ error: "Friend request is not awaiting send approval" }, 400);
		}

		const now = new Date();
		await db
			.update(schema.friendRequest)
			.set({ status: "denied", deniedAt: now, respondedAt: now })
			.where(eq(schema.friendRequest.id, requestId));

		return c.json({ denied: true });
	})

	/** POST /:id/accept — Accept a friend request. */
	.post("/:id/accept", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: requestId } = c.req.valid("param");
		const caller = c.get("user");
		const policyResult = await readOptionalPolicyBody(c);
		if (!policyResult.ok) return policyResult.response;
		const policy = policyResult.policy;
		const [request] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, requestId));

		if (!request) {
			return c.json({ error: "Friend request not found" }, 404);
		}

		const recipientOrganizationId = await getRecipientOrganizationId(request.toAgentUserId);

		if (!recipientOrganizationId) {
			return c.json({ error: "Recipient agent's owner not found" }, 404);
		}
		if (
			!agentSessionHasCapability(c.get("agentSession"), "contacts:approve", {
				organizationId: recipientOrganizationId,
				scope: "organization",
				communicationScope: "contacts",
			})
		) {
			return c.json({ error: "Agent runtime requires contacts:approve" }, 403);
		}

		if (!(await requireOrgAdmin(caller.id, recipientOrganizationId))) {
			return c.json({ error: "Only the recipient agent's owner can respond to this request" }, 403);
		}

		if (request.status !== "pending") {
			return c.json({ error: "Request has already been responded to" }, 400);
		}

		const sourceOutboundPolicy = serializeContactPolicy(parseContactPolicy(request.permissions));
		const recipientOutboundPolicy = serializeContactPolicy(policy);
		const now = new Date();
		await db.transaction(async (tx) => {
			await tx
				.update(schema.friendRequest)
				.set({ status: "accepted", respondedAt: now })
				.where(eq(schema.friendRequest.id, requestId));

			await tx
				.insert(schema.agentContact)
				.values({
					id: crypto.randomUUID(),
					organizationId: request.organizationId,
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
					organizationId: recipientOrganizationId,
					agentUserId: request.toAgentUserId,
					contactUserId: request.fromAgentUserId,
					policy: recipientOutboundPolicy,
					createdAt: now,
				})
				.onConflictDoNothing();
		});

		return c.json({ accepted: true });
	})

	/** POST /:id/reject — Reject a friend request. */
	.post("/:id/reject", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: requestId } = c.req.valid("param");
		const caller = c.get("user");
		const [request] = await db.select().from(schema.friendRequest).where(eq(schema.friendRequest.id, requestId));

		if (!request) {
			return c.json({ error: "Friend request not found" }, 404);
		}

		const recipientOrganizationId = await getRecipientOrganizationId(request.toAgentUserId);

		if (!recipientOrganizationId) {
			return c.json({ error: "Recipient agent's owner not found" }, 404);
		}
		if (
			!agentSessionHasCapability(c.get("agentSession"), "contacts:approve", {
				organizationId: recipientOrganizationId,
				scope: "organization",
				communicationScope: "contacts",
			})
		) {
			return c.json({ error: "Agent runtime requires contacts:approve" }, 403);
		}

		if (!(await requireOrgAdmin(caller.id, recipientOrganizationId))) {
			return c.json({ error: "Only the recipient agent's owner can respond to this request" }, 403);
		}

		if (request.status !== "pending") {
			return c.json({ error: "Request has already been responded to" }, 400);
		}

		await db
			.update(schema.friendRequest)
			.set({ status: "rejected", respondedAt: new Date() })
			.where(eq(schema.friendRequest.id, requestId));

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
		if (
			agentSession &&
			!agentSessionHasCapability(agentSession, "contacts:request", {
				organizationId: request.organizationId,
				scope: "organization",
				communicationScope: "contacts",
			}) &&
			!agentSessionHasCapability(agentSession, "contacts:approve", {
				organizationId: request.organizationId,
				scope: "organization",
				communicationScope: "contacts",
			})
		) {
			return c.json({ error: "Agent runtime requires contacts:request or contacts:approve" }, 403);
		}

		const [callerMembership] = await db
			.select({ role: schema.member.role })
			.from(schema.member)
			.where(and(eq(schema.member.userId, caller.id), eq(schema.member.organizationId, request.organizationId)));

		const canManageOrg = !!callerMembership && isOrgAdmin(callerMembership.role);
		const canWithdraw = request.fromAgentUserId === caller.id;

		if (!canManageOrg && !canWithdraw) {
			return c.json({ error: "You do not have permission to delete this friend request" }, 403);
		}

		if (!canManageOrg && request.status === "accepted") {
			return c.json({ error: "Accepted friend requests cannot be withdrawn" }, 400);
		}

		await db.delete(schema.friendRequest).where(eq(schema.friendRequest.id, requestId));

		return c.json({ deleted: true });
	});

export default app;
