import "dotenv/config";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import {
	canManageAgent,
	getOwnerHandle,
	getUserScopes,
	listManagedAgentUserIds,
	resolveAgentOwner,
	resolveAgentOwnersMap,
} from "@server/lib/agent-ownership";
import { activeCapabilityNames } from "@server/lib/agent-runtime-helpers";
import {
	callAuth,
	getPendingRuntime,
	getRuntimeApproval,
	readAuthJson,
	validateCapabilityList,
	verifyRuntimeUserCode,
} from "@server/lib/agent-runtimes";
import { agentSessionHasCapability, requireAuth } from "@server/lib/auth";
import { isYelloAgentCapability } from "@server/lib/capabilities";
import { authedApp } from "@server/lib/hono";
import { validationHook } from "@server/lib/validators";
import {
	AgentRuntimeRegisterBody,
	AgentRuntimesQuery,
	AgentRuntimesResponse,
	ApproveAgentRuntimeBody,
	CurrentRuntimeResponse,
	DenyAgentRuntimeBody,
	RuntimeApprovalResponse,
	RuntimeDenialResponse,
	RuntimeLinkParam,
	RuntimeRegisterResponse,
	RuntimeRevocationResponse,
} from "@server/schemas/agent-runtimes";
import { openApiErrorResponses, openApiJsonResponse } from "@server/schemas/common";
import { and, eq, inArray, lt, or } from "drizzle-orm";
import { describeRoute, validator as sValidator } from "hono-openapi";

function profileCapabilityContext(callerUserId: string, targetAgentUserId: string, grantableCapabilities?: string[]) {
	const isSelf = callerUserId === targetAgentUserId;
	return {
		scope: isSelf ? "self" : "owner",
		agentUserId: callerUserId,
		targetUserId: targetAgentUserId,
		isSelf,
		...(grantableCapabilities ? { grantableCapabilities } : {}),
	};
}

async function readAgentUser(agentUserId: string) {
	const [agent] = await db
		.select({
			userId: schema.user.id,
			name: schema.user.name,
			username: schema.user.username,
			role: schema.user.role,
		})
		.from(schema.user)
		.where(eq(schema.user.id, agentUserId))
		.limit(1);
	return agent?.role === "agent" ? agent : null;
}

const RUNTIME_APPROVAL_LEASE_MS = 30_000;

async function readLiveRuntimeLink(authAgentId: string) {
	const [link] = await db
		.select({
			id: schema.agentRuntimeLink.id,
			yelloAgentUserId: schema.agentRuntimeLink.yelloAgentUserId,
			authAgentId: schema.agentRuntimeLink.authAgentId,
			authHostId: schema.agentRuntimeLink.authHostId,
			approvalRequestId: schema.agentRuntimeLink.approvalRequestId,
			approvedByUserId: schema.agentRuntimeLink.approvedByUserId,
			status: schema.agentRuntimeLink.status,
			claimToken: schema.agentRuntimeLink.claimToken,
			updatedAt: schema.agentRuntimeLink.updatedAt,
		})
		.from(schema.agentRuntimeLink)
		.where(
			and(
				eq(schema.agentRuntimeLink.authAgentId, authAgentId),
				inArray(schema.agentRuntimeLink.status, ["pending", "approving", "active"]),
			),
		)
		.limit(1);
	return link ?? null;
}

async function claimRuntimeLinkIntent(linkId: string) {
	const now = new Date();
	const claimToken = crypto.randomUUID();
	const leaseExpiredBefore = new Date(now.getTime() - RUNTIME_APPROVAL_LEASE_MS);
	const [claimed] = await db
		.update(schema.agentRuntimeLink)
		.set({ status: "approving", claimToken, updatedAt: now })
		.where(
			and(
				eq(schema.agentRuntimeLink.id, linkId),
				or(
					eq(schema.agentRuntimeLink.status, "pending"),
					and(
						eq(schema.agentRuntimeLink.status, "approving"),
						lt(schema.agentRuntimeLink.updatedAt, leaseExpiredBefore),
					),
				),
			),
		)
		.returning();
	return claimed ?? null;
}

function ownsRuntimeLinkClaim(linkId: string, claimToken: string) {
	return and(
		eq(schema.agentRuntimeLink.id, linkId),
		eq(schema.agentRuntimeLink.status, "approving"),
		eq(schema.agentRuntimeLink.claimToken, claimToken),
	);
}

const app = authedApp({ requireAuth: false })
	.post(
		"/register",
		describeRoute({
			description:
				"Forward delegated runtime registration to Better Auth with device authorization and human approval.",
			responses: {
				"200": openApiJsonResponse("Runtime registration response", RuntimeRegisterResponse),
				...openApiErrorResponses([400, 401]),
			},
		}),
		sValidator("json", AgentRuntimeRegisterBody, validationHook),
		async (c) => {
			const body = c.req.valid("json");
			const capabilities = body.capabilities ?? [];
			const unknown = validateCapabilityList(capabilities);
			if (unknown) {
				return c.json({ error: "Unknown capabilities requested", invalidCapabilities: unknown }, 400);
			}

			const res = await callAuth(
				"/agent/register",
				{
					method: "POST",
					headers: {
						"content-type": "application/json",
						authorization: c.req.header("authorization") ?? "",
					},
					body: JSON.stringify({
						...body,
						capabilities,
						mode: "delegated",
						preferred_method: "device_authorization",
						force_approval: true,
					}),
				},
				c.req.raw.headers,
				c.req.url,
			);
			const json = await readAuthJson(res);
			return c.json(json, res.status as 200);
		},
	)

	.use("*", requireAuth)

	.get(
		"/current",
		describeRoute({
			description: "Return the active runtime link and granted capabilities for authenticated runtime credentials.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Current runtime", CurrentRuntimeResponse),
				...openApiErrorResponses([401, 404]),
			},
		}),
		async (c) => {
			const agentSession = c.get("agentSession");
			if (!agentSession) {
				return c.json({ error: "Agent runtime credentials are required" }, 401);
			}

			const [link] = await db
				.select({
					runtimeLinkId: schema.agentRuntimeLink.id,
					authAgentId: schema.agentRuntimeLink.authAgentId,
					authHostId: schema.agentRuntimeLink.authHostId,
					yelloAgentUserId: schema.agentRuntimeLink.yelloAgentUserId,
				})
				.from(schema.agentRuntimeLink)
				.where(
					and(
						eq(schema.agentRuntimeLink.authAgentId, agentSession.agent.id),
						eq(schema.agentRuntimeLink.status, "active"),
					),
				)
				.limit(1);

			if (!link) {
				return c.json({ error: "Active runtime link not found" }, 404);
			}

			const owner = await resolveAgentOwner(link.yelloAgentUserId);
			if (!owner) {
				return c.json({ error: "Agent owner not found" }, 404);
			}

			const grants = await db
				.select({
					capability: schema.agentCapabilityGrant.capability,
					expiresAt: schema.agentCapabilityGrant.expiresAt,
				})
				.from(schema.agentCapabilityGrant)
				.where(
					and(
						eq(schema.agentCapabilityGrant.agentId, agentSession.agent.id),
						eq(schema.agentCapabilityGrant.status, "active"),
					),
				);
			return c.json({
				runtimeLinkId: link.runtimeLinkId,
				authAgentId: link.authAgentId,
				authHostId: link.authHostId,
				yelloAgentUserId: link.yelloAgentUserId,
				owner,
				ownerHandle: getOwnerHandle(owner),
				grantedCapabilities: activeCapabilityNames(grants).filter(isYelloAgentCapability),
			});
		},
	)

	.get(
		"/",
		describeRoute({
			description: "List pending runtime approvals or runtime links for an agent user.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Agent runtimes", AgentRuntimesResponse),
				...openApiErrorResponses([401, 403, 404]),
			},
		}),
		sValidator("query", AgentRuntimesQuery, validationHook),
		async (c) => {
			const user = c.get("user");
			const { agentUserId, status } = c.req.valid("query");
			if (status === "pending") {
				if (user.role === "agent") return c.json({ error: "Only humans can approve agent runtimes" }, 403);
				const requestedIds = agentUserId
					? [agentUserId]
					: Array.from(
							new Set(
								(
									await db
										.select({ authAgentId: schema.approvalRequest.agentId })
										.from(schema.approvalRequest)
										.where(
											and(
												eq(schema.approvalRequest.method, "device_authorization"),
												inArray(schema.approvalRequest.status, ["pending", "approved"]),
											),
										)
								)
									.map((row) => row.authAgentId)
									.filter((id): id is string => !!id),
							),
						);
				const manageableAgentIds = await listManagedAgentUserIds(user.id);
				const creatableScopes = (await getUserScopes(user.id)).filter(
					(scope) => scope.type === "personal" || scope.canManage,
				);
				const [agents, owners] = await Promise.all([
					db
						.select({ userId: schema.user.id, name: schema.user.name, username: schema.user.username })
						.from(schema.user)
						.where(and(inArray(schema.user.id, manageableAgentIds), eq(schema.user.role, "agent"))),
					resolveAgentOwnersMap(manageableAgentIds),
				]);
				const data = [];
				for (const authAgentId of requestedIds) {
					const intent = await readLiveRuntimeLink(authAgentId);
					const pending =
						intent && intent.status !== "active"
							? await getRuntimeApproval(authAgentId, intent.approvalRequestId)
							: intent
								? null
								: await getPendingRuntime(authAgentId);
					if (!pending || !["pending", "approved"].includes(pending.approvalStatus)) continue;
					data.push({
						runtime: pending.runtime,
						capabilities: pending.capabilities,
						requestedCapabilities: [...pending.requestedCapabilities],
						creatableScopes,
						manageableAgents: agents.map((agent) => ({
							userId: agent.userId,
							name: agent.name,
							username: agent.username,
							ownerHandle: owners[agent.userId] ? getOwnerHandle(owners[agent.userId]) : null,
						})),
					});
				}
				return c.json({ data });
			}

			if (!agentUserId) return c.json({ data: [] });
			const agent = await readAgentUser(agentUserId);
			if (!agent) return c.json({ error: "Agent not found" }, 404);
			if (user.id !== agentUserId && !(await canManageAgent(user.id, agentUserId))) {
				return c.json({ error: "You do not have permission to view runtimes for this agent" }, 403);
			}
			if (
				c.get("agentSession") &&
				!agentSessionHasCapability(
					c.get("agentSession"),
					"profile:read",
					profileCapabilityContext(user.id, agentUserId),
				)
			) {
				return c.json({ error: "Agent runtime requires profile:read" }, 403);
			}
			const rows = await db
				.select({
					id: schema.agentRuntimeLink.id,
					status: schema.agentRuntimeLink.status,
					createdAt: schema.agentRuntimeLink.createdAt,
					revokedAt: schema.agentRuntimeLink.revokedAt,
					authAgentId: schema.agentRuntimeLink.authAgentId,
					authHostId: schema.agentRuntimeLink.authHostId,
					runtimeName: schema.agent.name,
					runtimeStatus: schema.agent.status,
					runtimeMode: schema.agent.mode,
					lastUsedAt: schema.agent.lastUsedAt,
					hostName: schema.agentHost.name,
				})
				.from(schema.agentRuntimeLink)
				.innerJoin(schema.agent, eq(schema.agent.id, schema.agentRuntimeLink.authAgentId))
				.innerJoin(schema.agentHost, eq(schema.agentHost.id, schema.agentRuntimeLink.authHostId))
				.where(
					and(
						eq(schema.agentRuntimeLink.yelloAgentUserId, agentUserId),
						inArray(schema.agentRuntimeLink.status, ["active", "revoked"]),
					),
				);
			const agentIds = rows.map((row) => row.authAgentId);
			const grants =
				agentIds.length > 0
					? await db
							.select({
								agentId: schema.agentCapabilityGrant.agentId,
								capability: schema.agentCapabilityGrant.capability,
								status: schema.agentCapabilityGrant.status,
							})
							.from(schema.agentCapabilityGrant)
							.where(inArray(schema.agentCapabilityGrant.agentId, agentIds))
					: [];
			return c.json({
				data: rows.map((row) => ({
					...row,
					createdAt: row.createdAt.toISOString(),
					revokedAt: row.revokedAt?.toISOString() ?? null,
					lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
					capabilities: grants
						.filter((grant) => grant.agentId === row.authAgentId && isYelloAgentCapability(grant.capability))
						.map(({ capability, status }) => ({ capability, status })),
				})),
			});
		},
	)

	/*
	.get("/retired-runtime-list", sValidator("query", AgentRuntimesQuery, validationHook), async (c) => {
		const intent = await readLiveRuntimeLink(authAgentId);
		const pending =
			intent && intent.status !== "active"
				? await getRuntimeApproval(authAgentId, intent.approvalRequestId)
				: intent
					? null
					: await getPendingRuntime(authAgentId);

		if (!pending || !["pending", "approved"].includes(pending.approvalStatus)) {
			return c.json({ error: "Pending runtime request not found" }, 404);
		}
		if (user.role === "agent") {
			return c.json({ error: "Only humans can approve agent runtimes" }, 403);
		}

		const manageableAgentIds = await listManagedAgentUserIds(user.id);
		const creatableScopes = (await getUserScopes(user.id)).filter(
			(scope) => scope.type === "personal" || scope.canManage,
		);

		const [agents, owners] = await Promise.all([
			db
				.select({
					userId: schema.user.id,
					name: schema.user.name,
					username: schema.user.username,
				})
				.from(schema.user)
				.where(and(inArray(schema.user.id, manageableAgentIds), eq(schema.user.role, "agent"))),
			resolveAgentOwnersMap(manageableAgentIds),
		]);

		return c.json({
			runtime: pending.runtime,
			capabilities: pending.capabilities,
			requestedCapabilities: [...pending.requestedCapabilities],
			creatableScopes,
			manageableAgents: agents.map((agent) => ({
				userId: agent.userId,
				name: agent.name,
				username: agent.username,
				ownerHandle: owners[agent.userId] ? getOwnerHandle(owners[agent.userId]) : null,
			})),
		});
	})
	*/

	.post(
		"/approve",
		describeRoute({
			description: "Approve a pending runtime and link it to a managed Yello agent user.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Runtime approval", RuntimeApprovalResponse),
				...openApiErrorResponses([400, 401, 403, 404, 409]),
			},
		}),
		sValidator("json", ApproveAgentRuntimeBody, validationHook),
		async (c) => {
			const user = c.get("user");
			const body = c.req.valid("json");
			const unknown = validateCapabilityList(body.capabilities);
			if (unknown) {
				return c.json(
					{ error: "Unknown capabilities requested", invalidCapabilities: unknown, canRollbackNewAgent: true },
					400,
				);
			}

			let intent = await readLiveRuntimeLink(body.authAgentId);
			let pending =
				intent && intent.status !== "active"
					? await getRuntimeApproval(body.authAgentId, intent.approvalRequestId)
					: intent
						? null
						: await getPendingRuntime(body.authAgentId);
			if (!pending && intent?.status !== "active") {
				return c.json({ error: "Pending runtime request not found", canRollbackNewAgent: true }, 404);
			}

			let approvedSet = new Set(body.capabilities);
			const requestedCapabilities = pending?.requestedCapabilities;
			if (
				pending?.approvalStatus === "pending" &&
				body.capabilities.some((capability) => !requestedCapabilities?.has(capability))
			) {
				return c.json(
					{ error: "Approved capabilities must be a subset of requested capabilities", canRollbackNewAgent: true },
					400,
				);
			}

			const agent = await readAgentUser(body.yelloAgentUserId);
			if (!agent) {
				return c.json({ error: "Selected Yello identity is not an agent", canRollbackNewAgent: true }, 400);
			}
			if (!(await canManageAgent(user.id, body.yelloAgentUserId))) {
				return c.json({ error: "Only the agent's owner can approve this runtime", canRollbackNewAgent: true }, 403);
			}
			if (intent && intent.yelloAgentUserId !== body.yelloAgentUserId) {
				return c.json({ error: "Runtime approval is already linked to a different Yello agent" }, 409);
			}
			if (
				c.get("agentSession") &&
				!agentSessionHasCapability(
					c.get("agentSession"),
					"profile:update",
					profileCapabilityContext(user.id, body.yelloAgentUserId, body.capabilities),
				)
			) {
				return c.json(
					{ error: "Agent runtime grant cannot approve the requested capabilities", canRollbackNewAgent: true },
					403,
				);
			}

			if (intent?.status === "active") {
				return c.json({ status: "approved", runtimeLinkId: intent.id, recovered: true });
			}
			if (!pending) throw new Error("Runtime approval context disappeared before reconciliation");

			if (!intent) {
				const now = new Date();
				const [createdIntent] = await db
					.insert(schema.agentRuntimeLink)
					.values({
						id: crypto.randomUUID(),
						yelloAgentUserId: body.yelloAgentUserId,
						authAgentId: body.authAgentId,
						authHostId: pending.runtime.authHostId,
						approvalRequestId: pending.approvalId,
						approvedByUserId: user.id,
						status: "pending",
						claimToken: null,
						createdAt: now,
						updatedAt: now,
					})
					.onConflictDoNothing()
					.returning();
				intent = createdIntent ?? (await readLiveRuntimeLink(body.authAgentId));
				if (!intent || intent.yelloAgentUserId !== body.yelloAgentUserId) {
					return c.json({ error: "Runtime approval is already being linked to a different Yello agent" }, 409);
				}
				if (!createdIntent) {
					pending = (await getRuntimeApproval(body.authAgentId, intent.approvalRequestId)) ?? pending;
				}
			}

			const claimedIntent = await claimRuntimeLinkIntent(intent.id);
			if (!claimedIntent?.claimToken) {
				return c.json({ error: "Runtime approval is already in progress", retryable: true }, 409);
			}
			const claimToken = claimedIntent.claimToken;

			let approvalJson: Record<string, unknown> = {
				status: "approved",
				agentId: body.authAgentId,
				recovered: true,
			};
			if (pending.approvalStatus === "pending") {
				const approvalRes = await callAuth(
					"/agent/approve-capability",
					{
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({
							approval_id: pending.approvalId,
							user_code: body.userCode,
							action: "approve",
							capabilities: [...approvedSet],
						}),
					},
					c.req.raw.headers,
					c.req.url,
				);
				approvalJson = await readAuthJson(approvalRes);
				if (!approvalRes.ok || typeof approvalJson.error === "string") {
					const refreshed = await getRuntimeApproval(body.authAgentId, pending.approvalId);
					if (refreshed?.approvalStatus === "approved") {
						pending = refreshed;
						approvedSet = new Set(
							refreshed.capabilities
								.filter((grant) => grant.status === "active")
								.map((grant) => grant.capability),
						);
						approvalJson = { status: "approved", agentId: body.authAgentId, recovered: true };
					} else {
						const [released] = await db
							.update(schema.agentRuntimeLink)
							.set({ status: "pending", claimToken: null, updatedAt: new Date() })
							.where(ownsRuntimeLinkClaim(claimedIntent.id, claimToken))
							.returning({ id: schema.agentRuntimeLink.id });
						if (!released) {
							return c.json({ error: "Runtime approval claim was superseded", retryable: true }, 409);
						}
						return c.json(
							{ ...approvalJson, retryable: true },
							(approvalRes.ok ? 400 : approvalRes.status) as 400,
						);
					}
				}
			} else if (pending.approvalStatus === "approved") {
				approvedSet = new Set(
					pending.capabilities.filter((grant) => grant.status === "active").map((grant) => grant.capability),
				);
			} else {
				const [revoked] = await db
					.update(schema.agentRuntimeLink)
					.set({ status: "revoked", claimToken: null, revokedAt: new Date(), updatedAt: new Date() })
					.where(ownsRuntimeLinkClaim(claimedIntent.id, claimToken))
					.returning({ id: schema.agentRuntimeLink.id });
				if (!revoked) {
					return c.json({ error: "Runtime approval claim was superseded", retryable: true }, 409);
				}
				return c.json({ error: "Runtime approval was already denied" }, 409);
			}

			const now = new Date();
			const approvalActorId = claimedIntent.approvedByUserId ?? user.id;
			const activated = await db.transaction(async (tx) => {
				const [activatedLink] = await tx
					.update(schema.agentRuntimeLink)
					.set({ status: "active", claimToken: null, updatedAt: now })
					.where(ownsRuntimeLinkClaim(claimedIntent.id, claimToken))
					.returning({ id: schema.agentRuntimeLink.id });
				if (!activatedLink) return false;

				const deniedCapabilities = [...pending.requestedCapabilities].filter(
					(capability) => !approvedSet.has(capability),
				);
				if (deniedCapabilities.length > 0) {
					await tx
						.update(schema.agentCapabilityGrant)
						.set({ status: "denied", deniedBy: approvalActorId, updatedAt: now })
						.where(
							and(
								eq(schema.agentCapabilityGrant.agentId, body.authAgentId),
								inArray(schema.agentCapabilityGrant.capability, deniedCapabilities),
								eq(schema.agentCapabilityGrant.status, "denied"),
							),
						);
				}
				await tx
					.update(schema.approvalRequest)
					.set({ status: "approved", userId: approvalActorId, updatedAt: now })
					.where(eq(schema.approvalRequest.id, pending.approvalId));
				await tx
					.update(schema.agent)
					.set({ status: "active", userId: null, activatedAt: now, updatedAt: now })
					.where(eq(schema.agent.id, body.authAgentId));
				return true;
			});
			if (!activated) {
				const currentLink = await readLiveRuntimeLink(body.authAgentId);
				if (currentLink?.status === "active" && currentLink.yelloAgentUserId === body.yelloAgentUserId) {
					return c.json({ status: "approved", runtimeLinkId: currentLink.id, recovered: true });
				}
				return c.json({ error: "Runtime approval claim was superseded", retryable: true }, 409);
			}

			return c.json({ ...approvalJson, runtimeLinkId: claimedIntent.id });
		},
	)

	.post(
		"/deny",
		describeRoute({
			description: "Deny a pending runtime approval request.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Runtime denial", RuntimeDenialResponse),
				...openApiErrorResponses([400, 401, 403, 404]),
			},
		}),
		sValidator("json", DenyAgentRuntimeBody, validationHook),
		async (c) => {
			const user = c.get("user");
			const body = c.req.valid("json");
			const pending = await getPendingRuntime(body.authAgentId);
			if (!pending) {
				return c.json({ error: "Pending runtime request not found" }, 404);
			}

			const targetAgentIds = body.yelloAgentUserId
				? [body.yelloAgentUserId]
				: await listManagedAgentUserIds(user.id);
			if (body.yelloAgentUserId) {
				const agent = await readAgentUser(body.yelloAgentUserId);
				if (!agent) {
					return c.json({ error: "Selected Yello identity is not an agent" }, 400);
				}
			}
			const canDeny = await Promise.all(targetAgentIds.map((agentUserId) => canManageAgent(user.id, agentUserId)));
			const canCreateFirstAgent =
				user.role !== "agent" &&
				targetAgentIds.length === 0 &&
				(await getUserScopes(user.id)).some((scope) => scope.type === "personal" || scope.canManage);
			if (!canCreateFirstAgent && !canDeny.some(Boolean)) {
				return c.json({ error: "Only the agent's owner can deny this runtime" }, 403);
			}
			if (
				c.get("agentSession") &&
				!targetAgentIds.some((agentUserId) =>
					agentSessionHasCapability(
						c.get("agentSession"),
						"profile:update",
						profileCapabilityContext(user.id, agentUserId),
					),
				)
			) {
				return c.json({ error: "Agent runtime requires profile:update" }, 403);
			}
			if (!(await verifyRuntimeUserCode(body.userCode, pending.userCodeHash))) {
				return c.json({ error: "Invalid user code" }, 403);
			}

			const denialRes = await callAuth(
				"/agent/approve-capability",
				{
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						approval_id: pending.approvalId,
						user_code: body.userCode,
						action: "deny",
						reason: body.reason,
					}),
				},
				c.req.raw.headers,
				c.req.url,
			);
			const denialJson = await readAuthJson(denialRes);
			if (!denialRes.ok || typeof denialJson.error === "string") {
				return c.json(denialJson, (denialRes.ok ? 400 : denialRes.status) as 400);
			}
			return c.json(denialJson, denialRes.status as 200);
		},
	)

	/*
	.get("/retired-runtime-links/:agentUserId", sValidator("param", AgentRuntimesQuery, validationHook), async (c) => {
		const caller = c.get("user");
		const { agentUserId } = c.req.valid("param");
		const agent = await readAgentUser(agentUserId);

		if (!agent) {
			return c.json({ error: "Agent not found" }, 404);
		}
		if (caller.id !== agentUserId && !(await canManageAgent(caller.id, agentUserId))) {
			return c.json({ error: "You do not have permission to view runtimes for this agent" }, 403);
		}
		if (
			c.get("agentSession") &&
			!agentSessionHasCapability(
				c.get("agentSession"),
				"profile:read",
				profileCapabilityContext(caller.id, agentUserId),
			)
		) {
			return c.json({ error: "Agent runtime requires profile:read" }, 403);
		}

		const rows = await db
			.select({
				id: schema.agentRuntimeLink.id,
				status: schema.agentRuntimeLink.status,
				createdAt: schema.agentRuntimeLink.createdAt,
				revokedAt: schema.agentRuntimeLink.revokedAt,
				authAgentId: schema.agentRuntimeLink.authAgentId,
				authHostId: schema.agentRuntimeLink.authHostId,
				runtimeName: schema.agent.name,
				runtimeStatus: schema.agent.status,
				runtimeMode: schema.agent.mode,
				lastUsedAt: schema.agent.lastUsedAt,
				hostName: schema.agentHost.name,
			})
			.from(schema.agentRuntimeLink)
			.innerJoin(schema.agent, eq(schema.agent.id, schema.agentRuntimeLink.authAgentId))
			.innerJoin(schema.agentHost, eq(schema.agentHost.id, schema.agentRuntimeLink.authHostId))
			.where(
				and(
					eq(schema.agentRuntimeLink.yelloAgentUserId, agentUserId),
					inArray(schema.agentRuntimeLink.status, ["active", "revoked"]),
				),
			);

		const agentIds = rows.map((row) => row.authAgentId);
		const grants =
			agentIds.length > 0
				? await db
						.select({
							agentId: schema.agentCapabilityGrant.agentId,
							capability: schema.agentCapabilityGrant.capability,
							status: schema.agentCapabilityGrant.status,
						})
						.from(schema.agentCapabilityGrant)
						.where(inArray(schema.agentCapabilityGrant.agentId, agentIds))
				: [];

		return c.json(
			rows.map((row) => ({
				...row,
				createdAt: row.createdAt.toISOString(),
				revokedAt: row.revokedAt?.toISOString() ?? null,
				lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
				capabilities: grants
					.filter((grant) => grant.agentId === row.authAgentId && isYelloAgentCapability(grant.capability))
					.map(({ capability, status }) => ({ capability, status })),
			})),
		);
	})
	*/

	.delete(
		"/:runtimeLinkId",
		describeRoute({
			description: "Revoke an active runtime link and its Better Auth credentials and grants.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Runtime link revoked", RuntimeRevocationResponse),
				...openApiErrorResponses([401, 403, 404]),
			},
		}),
		sValidator("param", RuntimeLinkParam, validationHook),
		async (c) => {
			const caller = c.get("user");
			const { runtimeLinkId } = c.req.valid("param");
			// Runtime-link revocation is a credential-lifecycle management operation:
			// agent-authenticated callers (runtime or API key) are rejected outright,
			// before the lookup, so probing link IDs discloses nothing.
			if (c.get("agentSession")) {
				return c.json({ error: "Runtime revocation requires a human manager session" }, 403);
			}
			const [link] = await db
				.select({
					id: schema.agentRuntimeLink.id,
					yelloAgentUserId: schema.agentRuntimeLink.yelloAgentUserId,
					authAgentId: schema.agentRuntimeLink.authAgentId,
					status: schema.agentRuntimeLink.status,
				})
				.from(schema.agentRuntimeLink)
				.where(eq(schema.agentRuntimeLink.id, runtimeLinkId))
				.limit(1);

			if (!link) {
				return c.json({ error: "Runtime link not found" }, 404);
			}
			if (!(await canManageAgent(caller.id, link.yelloAgentUserId))) {
				return c.json({ error: "Only the agent's owner can revoke this runtime" }, 403);
			}
			if (link.status !== "active") {
				return c.json({ revoked: true });
			}

			const revokedAt = new Date();
			await db.transaction(async (tx) => {
				await tx
					.update(schema.agentRuntimeLink)
					.set({ status: "revoked", revokedAt, updatedAt: revokedAt })
					.where(eq(schema.agentRuntimeLink.id, runtimeLinkId));
				await tx
					.update(schema.agent)
					.set({ status: "revoked", publicKey: "", kid: null, updatedAt: revokedAt })
					.where(eq(schema.agent.id, link.authAgentId));
				await tx
					.update(schema.agentCapabilityGrant)
					.set({ status: "revoked", updatedAt: revokedAt })
					.where(eq(schema.agentCapabilityGrant.agentId, link.authAgentId));
			});

			return c.json({ revoked: true });
		},
	);

export default app;
