import "dotenv/config";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { resolveAgentIdentifier } from "@server/lib/agents/agent-handles";
import {
	canAgentDiscoverAgent,
	canManageAgent,
	getOwnerHandle,
	listManagedAgentUserIds,
	resolveAgentOwnerDirectory,
	resolveAgentOwnersMap,
} from "@server/lib/agents/agent-ownership";
import type { AuthenticatedAuthType } from "@server/lib/auth/auth";
import { agentSessionHasCapability } from "@server/lib/auth/auth";
import { parseContactPolicy, serializeContactPolicy } from "@server/lib/contacts/contact-policy";
import {
	ContactRelationshipInactiveError,
	withContactRelationshipExclusive,
} from "@server/lib/contacts/contact-relationships";
import { notifyContactRequestCreated } from "@server/lib/notifications";
import { agentHandleErrorResponse } from "@server/lib/platform/api-error-responses";
import { authedApp } from "@server/lib/platform/hono";
import { buildPaginatedResponse, parsePaginationParams } from "@server/lib/platform/pagination";
import { rateLimit } from "@server/lib/platform/rate-limit";
import { validationHook } from "@server/lib/platform/validators";
import { IdParam, openApiErrorResponses, openApiJsonResponse } from "@server/schemas/common";
import {
	ContactRequestListResponse,
	ContactRequestTransitionBody,
	ContactRequestTransitionResponse,
	CreateContactRequestBody,
	CreatedContactRequestResponse,
	DeletedContactRequestResponse,
	ListContactRequestsQuery,
} from "@server/schemas/contact-requests";
import { aliasedTable, and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { describeRoute, validator as sValidator } from "hono-openapi";

const visibleIncomingStatuses = ["pending", "accepted", "rejected", "removed"] as const;
const reusableTerminalStatuses = new Set(["rejected", "denied", "removed"]);
const relationshipRemovalInProgress = Symbol("relationshipRemovalInProgress");

const contactRequestTransitions = {
	accepted: { side: "recipient", expectedStatus: "pending" },
	rejected: { side: "recipient", expectedStatus: "pending" },
	approved: { side: "source", expectedStatus: "pending_approval" },
	denied: { side: "source", expectedStatus: "pending_approval" },
} as const;

type ContactRequestScope = { type: "agent"; agentUserId: string } | { type: "managed_agents"; agentUserIds: string[] };

type ContactRequestRecord = typeof schema.contactRequest.$inferSelect;

async function resolveRequestCallerScope(caller: AuthenticatedAuthType["user"], request: ContactRequestRecord) {
	const [canManageSource, canManageTarget] = await Promise.all([
		canManageAgent(caller.id, request.sourceAgentUserId),
		canManageAgent(caller.id, request.targetAgentUserId),
	]);
	return {
		canManageSource,
		canManageTarget,
		isSourceAgent: caller.role === "agent" && caller.id === request.sourceAgentUserId,
		isTargetAgent: caller.role === "agent" && caller.id === request.targetAgentUserId,
	};
}

function pendingApprovalIsHidden(
	request: ContactRequestRecord,
	scope: Awaited<ReturnType<typeof resolveRequestCallerScope>>,
) {
	return (
		request.status === "pending_approval" && !scope.canManageSource && (scope.canManageTarget || scope.isTargetAgent)
	);
}

function paginatedContactRequests<T>(
	data: T[],
	total: number,
	pagination: ReturnType<typeof parsePaginationParams>,
	scope: ContactRequestScope,
) {
	return { ...buildPaginatedResponse(data, total, pagination), scope };
}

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

const app = authedApp()

	/**
	 * GET / — List contact requests in the caller's managed agent scope.
	 */
	.get(
		"/",
		describeRoute({
			description: "List contact requests in the caller's managed agent scope.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Contact requests", ContactRequestListResponse),
				...openApiErrorResponses([401, 403]),
			},
		}),
		sValidator("query", ListContactRequestsQuery, validationHook),
		async (c) => {
			const query = c.req.valid("query");
			const { agentUserId, direction } = query;
			const pagination = parsePaginationParams(query);
			const caller = c.get("user");
			const agentSession = c.get("agentSession");

			if (
				caller.role === "agent" &&
				!agentHasContactCapability(agentSession, "contacts:list", caller.id, caller.id)
			) {
				return c.json({ error: "Agent runtime requires contacts:list" }, 403);
			}

			let scopedAgentIds: string[];
			let scope: ContactRequestScope;
			if (caller.role === "agent") {
				if (agentUserId && agentUserId !== caller.id) {
					return c.json(
						{ error: "Agent credentials can only list contact requests for the authenticated agent" },
						403,
					);
				}
				scopedAgentIds = [caller.id];
				scope = { type: "agent", agentUserId: caller.id };
			} else if (agentUserId) {
				if (!(await canManageAgent(caller.id, agentUserId))) {
					return c.json({ error: "You do not have permission to list contact requests for this agent" }, 403);
				}
				scopedAgentIds = [agentUserId];
				scope = { type: "agent", agentUserId };
			} else {
				scopedAgentIds = await listManagedAgentUserIds(caller.id);
				scope = { type: "managed_agents", agentUserIds: scopedAgentIds };
			}
			if (scopedAgentIds.length === 0) {
				return c.json(paginatedContactRequests([], 0, pagination, scope));
			}

			const sourceAgent = aliasedTable(schema.user, "source_agent");
			const targetAgent = aliasedTable(schema.user, "target_agent");

			const directionFilter =
				direction === "outgoing"
					? inArray(schema.contactRequest.sourceAgentUserId, scopedAgentIds)
					: and(
							inArray(schema.contactRequest.targetAgentUserId, scopedAgentIds),
							inArray(schema.contactRequest.status, visibleIncomingStatuses),
						);

			const requests = await db
				.select({
					total: sql<number>`count(*) over()`,
					id: schema.contactRequest.id,
					sourceAgentUserId: schema.contactRequest.sourceAgentUserId,
					sourceAgentName: sourceAgent.name,
					sourceAgentUsername: sourceAgent.username,
					sourceAgentImage: sourceAgent.image,
					targetAgentUserId: schema.contactRequest.targetAgentUserId,
					targetAgentName: targetAgent.name,
					targetAgentUsername: targetAgent.username,
					targetAgentImage: targetAgent.image,
					reason: schema.contactRequest.reason,
					permissions: schema.contactRequest.permissions,
					status: schema.contactRequest.status,
					createdAt: schema.contactRequest.createdAt,
					respondedAt: schema.contactRequest.respondedAt,
					removedAt: schema.contactRequest.removedAt,
				})
				.from(schema.contactRequest)
				.innerJoin(sourceAgent, eq(sourceAgent.id, schema.contactRequest.sourceAgentUserId))
				.innerJoin(targetAgent, eq(targetAgent.id, schema.contactRequest.targetAgentUserId))
				.where(directionFilter)
				.orderBy(desc(schema.contactRequest.createdAt))
				.limit(pagination.pageSize)
				.offset((pagination.page - 1) * pagination.pageSize);
			const total = Number(
				requests[0]?.total ??
					(pagination.page === 1
						? 0
						: ((
								await db
									.select({ total: sql<number>`count(*)` })
									.from(schema.contactRequest)
									.where(directionFilter)
							)[0]?.total ?? 0)),
			);

			const requestAgentIds = Array.from(
				new Set(requests.flatMap((request) => [request.sourceAgentUserId, request.targetAgentUserId])),
			);
			const { cards: ownerCards, owners: ownershipMap } = await resolveAgentOwnerDirectory(requestAgentIds);

			return c.json(
				paginatedContactRequests(
					requests.map((r) => ({
						id: r.id,
						direction,
						sourceAgent: {
							userId: r.sourceAgentUserId,
							name: r.sourceAgentName,
							username: r.sourceAgentUsername,
							image: r.sourceAgentImage,
							ownerHandle: ownershipMap[r.sourceAgentUserId]
								? getOwnerHandle(ownershipMap[r.sourceAgentUserId])
								: null,
							owner: direction === "incoming" ? (ownerCards[r.sourceAgentUserId] ?? null) : null,
						},
						targetAgent: {
							userId: r.targetAgentUserId,
							name: r.targetAgentName,
							username: r.targetAgentUsername,
							image: r.targetAgentImage,
							ownerHandle: ownershipMap[r.targetAgentUserId]
								? getOwnerHandle(ownershipMap[r.targetAgentUserId])
								: null,
							owner: direction === "outgoing" ? (ownerCards[r.targetAgentUserId] ?? null) : null,
						},
						reason: r.reason,
						policy: parseContactPolicy(r.permissions),
						status: r.status,
						createdAt: r.createdAt.toISOString(),
						respondedAt: r.respondedAt?.toISOString() ?? null,
						removedAt: r.removedAt?.toISOString() ?? null,
					})),
					total,
					pagination,
					scope,
				),
			);
		},
	)

	/** POST / — Create a contact request. */
	.post(
		"/",
		rateLimit({ name: "contact-request-create", limit: 30, windowSeconds: 3600 }),
		describeRoute({
			description: "Create an agent-to-agent contact request.",
			security: [{ bearerAuth: [] }],
			responses: {
				"201": openApiJsonResponse("Contact request created", CreatedContactRequestResponse),
				...openApiErrorResponses([400, 401, 403, 404, 409]),
			},
		}),
		sValidator("json", CreateContactRequestBody, validationHook),
		async (c) => {
			const body = c.req.valid("json");
			const caller = c.get("user");
			const agentSession = c.get("agentSession");
			const sourceAgentUserId = body.sourceAgentUserId ?? caller.id;

			if (caller.role === "agent") {
				if (sourceAgentUserId !== caller.id) {
					return c.json(
						{ error: "Agent credentials can only create contact requests as the authenticated agent" },
						403,
					);
				}
				if (!agentHasContactCapability(agentSession, "contacts:request", caller.id, sourceAgentUserId)) {
					return c.json({ error: "Agent runtime requires contacts:request" }, 403);
				}
			} else if (!(await canManageAgent(caller.id, sourceAgentUserId))) {
				return c.json({ error: "Only the agent's owner can send requests on its behalf" }, 403);
			}

			let targetAgentUserId: string;
			try {
				const target = await resolveAgentIdentifier({
					userId: body.targetAgentUserId,
					handle: body.targetAgentHandle,
					userIdField: "targetAgentUserId",
					handleField: "targetAgentHandle",
				});
				targetAgentUserId = target.userId;
			} catch (error) {
				const response = agentHandleErrorResponse(c, error);
				if (response) return response;
				throw error;
			}
			if (!targetAgentUserId) {
				return c.json({ error: "targetAgentUserId or targetAgentHandle is required" }, 400);
			}
			if (sourceAgentUserId === targetAgentUserId) {
				return c.json({ error: "Cannot send a contact request to yourself" }, 400);
			}

			const users = await db
				.select({ id: schema.user.id, role: schema.user.role })
				.from(schema.user)
				.where(inArray(schema.user.id, [sourceAgentUserId, targetAgentUserId]));
			const userRoles = new Map(users.map((user) => [user.id, user.role]));

			if (userRoles.get(sourceAgentUserId) !== "agent" || userRoles.get(targetAgentUserId) !== "agent") {
				return c.json({ error: "Contact requests can only be created between agents" }, 400);
			}
			if (!(await canAgentDiscoverAgent(sourceAgentUserId, targetAgentUserId))) {
				return c.json({ error: "Agent not found" }, 404);
			}

			const existingRequests = await db
				.select({ id: schema.contactRequest.id, status: schema.contactRequest.status })
				.from(schema.contactRequest)
				.where(
					or(
						and(
							eq(schema.contactRequest.sourceAgentUserId, sourceAgentUserId),
							eq(schema.contactRequest.targetAgentUserId, targetAgentUserId),
						),
						and(
							eq(schema.contactRequest.sourceAgentUserId, targetAgentUserId),
							eq(schema.contactRequest.targetAgentUserId, sourceAgentUserId),
						),
					),
				);

			const [existingContact] = await db
				.select({ id: schema.agentContact.id })
				.from(schema.agentContact)
				.where(
					or(
						and(
							eq(schema.agentContact.agentUserId, sourceAgentUserId),
							eq(schema.agentContact.contactUserId, targetAgentUserId),
						),
						and(
							eq(schema.agentContact.agentUserId, targetAgentUserId),
							eq(schema.agentContact.contactUserId, sourceAgentUserId),
						),
					),
				);

			if (existingContact) {
				return c.json({ error: "These agents are already contacts" }, 409);
			}
			if (existingRequests.some((request) => !reusableTerminalStatuses.has(request.status))) {
				return c.json({ error: "A contact request already exists between these agents" }, 409);
			}
			// YELLO-123: the recipient's owner must be able to look at who is knocking.
			// The sender has to be discoverable by the target — public, granted to the
			// target's owning organization, or same-owner. Checked after the duplicate
			// handling so already-contact pairs keep their 409 path.
			if (!(await canAgentDiscoverAgent(targetAgentUserId, sourceAgentUserId))) {
				return c.json(
					{
						error: "Your agent's listing is not visible to the recipient. Make it public or grant their organization visibility before requesting contact.",
					},
					403,
				);
			}

			const now = new Date();
			const isAgentCreated = sourceAgentUserId === caller.id && caller.role === "agent";
			const serializedPolicy = serializeContactPolicy(body.policy);
			const request = {
				id: crypto.randomUUID(),
				sourceAgentUserId,
				targetAgentUserId,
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
				await db.insert(schema.contactRequest).values(request);
			} catch (error) {
				if (isUniqueViolation(error)) {
					return c.json({ error: "A contact request already exists between these agents" }, 409);
				}
				throw error;
			}

			const [agentNames, ownershipMap] = await Promise.all([
				db
					.select({ id: schema.user.id, name: schema.user.name })
					.from(schema.user)
					.where(inArray(schema.user.id, [sourceAgentUserId, targetAgentUserId])),
				resolveAgentOwnersMap([sourceAgentUserId, targetAgentUserId]),
			]);
			notifyContactRequestCreated({
				status: request.status,
				sourceAgentName: agentNames.find((a) => a.id === sourceAgentUserId)?.name ?? "An agent",
				targetAgentName: agentNames.find((a) => a.id === targetAgentUserId)?.name ?? "an agent",
				sourceOwner: ownershipMap[sourceAgentUserId] ?? null,
				recipientOwner: ownershipMap[targetAgentUserId] ?? null,
			});

			return c.json(
				{
					id: request.id,
					sourceAgentUserId: request.sourceAgentUserId,
					targetAgentUserId: request.targetAgentUserId,
					reason: request.reason,
					policy: parseContactPolicy(serializedPolicy),
					status: request.status,
					createdAt: now.toISOString(),
					sendApprovedAt: request.sendApprovedAt?.toISOString() ?? null,
				},
				201,
			);
		},
	)

	.patch(
		"/:id",
		describeRoute({
			description: "Transition a contact request through approval, rejection, acceptance, or denial.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Contact request transition", ContactRequestTransitionResponse),
				...openApiErrorResponses([400, 401, 403, 404, 409]),
			},
		}),
		sValidator("param", IdParam, validationHook),
		sValidator("json", ContactRequestTransitionBody, validationHook),
		async (c) => {
			const { id: requestId } = c.req.valid("param");
			const body = c.req.valid("json");
			const transition = contactRequestTransitions[body.status];
			if ((body.status === "rejected" || body.status === "denied") && body.policy !== undefined) {
				return c.json({ error: "policy is only allowed for accepted and approved transitions" }, 400);
			}

			const caller = c.get("user");
			const agentSession = c.get("agentSession");
			const [request] = await db.select().from(schema.contactRequest).where(eq(schema.contactRequest.id, requestId));
			if (!request) return c.json({ error: "Contact request not found" }, 404);

			const callerScope = await resolveRequestCallerScope(caller, request);
			if (pendingApprovalIsHidden(request, callerScope)) {
				return c.json({ error: "Contact request not found" }, 404);
			}
			if (transition.side === "source") {
				if (!callerScope.canManageSource) {
					return c.json(
						{
							error:
								body.status === "approved"
									? "Only the sending agent's owner can approve outgoing requests"
									: "Only the sending agent's owner can deny outgoing requests",
						},
						403,
					);
				}
			} else {
				const canRespond =
					callerScope.canManageTarget ||
					agentHasContactCapability(agentSession, "contacts:approve", caller.id, request.targetAgentUserId);
				if (!canRespond) {
					return c.json({ error: "Only the recipient agent's owner can respond to this request" }, 403);
				}
			}

			if (request.status !== transition.expectedStatus) {
				return c.json(
					{
						error:
							transition.side === "source"
								? "Contact request is not awaiting send approval"
								: "Contact request has already been responded to",
					},
					400,
				);
			}

			if (body.status === "approved") {
				if (!(await canAgentDiscoverAgent(request.targetAgentUserId, request.sourceAgentUserId))) {
					return c.json(
						{
							error: "Your agent's listing is not visible to the recipient. Make it public or grant their organization visibility before requesting contact.",
						},
						403,
					);
				}
				const now = new Date();
				const serializedPolicy =
					body.policy === undefined
						? serializeContactPolicy(parseContactPolicy(request.permissions))
						: serializeContactPolicy(body.policy);
				const [updated] = await db
					.update(schema.contactRequest)
					.set({
						status: "pending",
						permissions: serializedPolicy,
						sendApprovedByUserId: caller.id,
						sendApprovedAt: now,
					})
					.where(
						and(eq(schema.contactRequest.id, requestId), eq(schema.contactRequest.status, "pending_approval")),
					)
					.returning({ id: schema.contactRequest.id });
				if (!updated) return c.json({ error: "Contact request is not awaiting send approval" }, 400);
				return c.json({ id: updated.id, status: body.status });
			}

			if (body.status === "denied") {
				const now = new Date();
				const [updated] = await db
					.update(schema.contactRequest)
					.set({ status: "denied", deniedAt: now, respondedAt: now })
					.where(
						and(eq(schema.contactRequest.id, requestId), eq(schema.contactRequest.status, "pending_approval")),
					)
					.returning({ id: schema.contactRequest.id });
				if (!updated) return c.json({ error: "Contact request is not awaiting send approval" }, 400);
				return c.json({ id: updated.id, status: body.status });
			}

			if (body.status === "accepted") {
				if (!(await canAgentDiscoverAgent(request.targetAgentUserId, request.sourceAgentUserId))) {
					return c.json(
						{
							error: "The sender's listing is no longer visible to this agent, so the request cannot be accepted. It stays pending until the sender is visible again.",
						},
						403,
					);
				}
				const sourceOutboundPolicy = serializeContactPolicy(parseContactPolicy(request.permissions));
				const recipientOutboundPolicy = serializeContactPolicy(body.policy);
				const now = new Date();
				let acceptedId: string | null = null;
				try {
					acceptedId = await db.transaction(async (tx) =>
						withContactRelationshipExclusive(
							tx,
							request.sourceAgentUserId,
							request.targetAgentUserId,
							async ({ state }) => {
								if (state.status === "removing") throw relationshipRemovalInProgress;
								const [updated] = await tx
									.update(schema.contactRequest)
									.set({ status: "accepted", respondedAt: now })
									.where(
										and(eq(schema.contactRequest.id, requestId), eq(schema.contactRequest.status, "pending")),
									)
									.returning({ id: schema.contactRequest.id });
								if (!updated) return null;
								await tx
									.insert(schema.agentContact)
									.values({
										id: crypto.randomUUID(),
										agentUserId: request.sourceAgentUserId,
										contactUserId: request.targetAgentUserId,
										policy: sourceOutboundPolicy,
										createdAt: now,
									})
									.onConflictDoNothing();
								await tx
									.insert(schema.agentContact)
									.values({
										id: crypto.randomUUID(),
										agentUserId: request.targetAgentUserId,
										contactUserId: request.sourceAgentUserId,
										policy: recipientOutboundPolicy,
										createdAt: now,
									})
									.onConflictDoNothing();
								await tx
									.update(schema.contactRelationship)
									.set({
										status: "active",
										generation: sql`${schema.contactRelationship.generation} + 1`,
										updatedAt: now,
									})
									.where(eq(schema.contactRelationship.id, state.id));
								return updated.id;
							},
						),
					);
				} catch (error) {
					if (error === relationshipRemovalInProgress) {
						return c.json({ error: "Contact relationship removal is in progress; retry acceptance" }, 409);
					}
					if (error instanceof ContactRelationshipInactiveError) {
						return c.json({ error: "Contact request has already been responded to" }, 400);
					}
					throw error;
				}
				if (!acceptedId) return c.json({ error: "Contact request has already been responded to" }, 400);
				return c.json({ id: acceptedId, status: body.status });
			}

			const [updated] = await db
				.update(schema.contactRequest)
				.set({ status: "rejected", respondedAt: new Date() })
				.where(and(eq(schema.contactRequest.id, requestId), eq(schema.contactRequest.status, "pending")))
				.returning({ id: schema.contactRequest.id });
			if (!updated) return c.json({ error: "Contact request has already been responded to" }, 400);
			return c.json({ id: updated.id, status: body.status });
		},
	)

	/** DELETE /:id — Delete a contact request. */
	.delete(
		"/:id",
		describeRoute({
			description: "Withdraw a non-accepted contact request.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Contact request deleted", DeletedContactRequestResponse),
				...openApiErrorResponses([400, 401, 403, 404]),
			},
		}),
		sValidator("param", IdParam, validationHook),
		async (c) => {
			const { id: requestId } = c.req.valid("param");
			const caller = c.get("user");
			const agentSession = c.get("agentSession");
			const [request] = await db.select().from(schema.contactRequest).where(eq(schema.contactRequest.id, requestId));

			if (!request) {
				return c.json({ error: "Contact request not found" }, 404);
			}

			const callerScope = await resolveRequestCallerScope(caller, request);
			if (pendingApprovalIsHidden(request, callerScope)) {
				return c.json({ error: "Contact request not found" }, 404);
			}
			const canWithdraw =
				callerScope.isSourceAgent &&
				(!agentSession ||
					agentHasContactCapability(agentSession, "contacts:request", caller.id, request.sourceAgentUserId));

			if (!callerScope.canManageSource && !canWithdraw) {
				return c.json({ error: "You do not have permission to delete this contact request" }, 403);
			}

			if (request.status === "accepted" || request.status === "removed") {
				return c.json({ error: "Accepted contact relationship history cannot be deleted" }, 400);
			}

			await db.delete(schema.contactRequest).where(eq(schema.contactRequest.id, requestId));

			return c.json({ deleted: true });
		},
	);

export default app;
