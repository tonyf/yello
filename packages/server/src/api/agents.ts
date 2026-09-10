import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { liveAgentProfileCondition } from "@server/features/agents/agent-profile-lifecycle";
import {
	activateEphemeralAgentRuntime,
	bindPersistentAgentRuntime,
	denyEphemeralAgentRuntime,
	getPendingAgentApproval,
} from "@server/features/agents/agent-runtime-binding";
import { AGENT_CAPABILITY, DEFAULT_AGENT_CAPABILITIES } from "@server/features/agents/capabilities";
import {
	deleteOwnedAgent,
	OwnedAgentError,
	unpublishOwnedAgent,
	updateOwnedAgent,
} from "@server/features/agents/owned-agent-management";
import {
	decidePublication,
	inspectPublicationApproval,
	publicationStatus,
	publishApproved,
	startPublication,
} from "@server/features/agents/publication-approval";
import type { AuthenticatedAuthType } from "@server/features/auth";
import {
	requireAgent,
	requireAgentCapability,
	requireAuth,
	requireHuman,
	requireOwnerHuman,
} from "@server/features/auth";
import {
	PublicAgentQuotaError,
	requireAgentScopeMembership,
	requirePublicAgentCapacity,
	syncPublicAgentUsage,
} from "@server/features/billing";
import { getWebUrl } from "@server/infra/portless";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import {
	AgentLifecycleResponse,
	AgentProfileId,
	AgentPublicationApprovalQuery,
	AgentPublicationDecisionBody,
	AgentPublicationParams,
	AgentPublishBody,
	AgentPublishResponse,
	AgentSelfResponse,
	AgentSelfUpdateBody,
	AgentUnpublishResponse,
	EphemeralAgentBootstrapBody,
	EphemeralAgentCreateBody,
	EphemeralAgentDenyBody,
	EphemeralAgentDenyResponse,
	OwnedAgentDeleteResponse,
	OwnedAgentParams,
	OwnedAgentUpdateBody,
	PendingAgentApprovalParams,
	PendingAgentApprovalQuery,
	PendingAgentApprovalResponse,
	PersistentAgentBindBody,
	PersistentAgentCreateBody,
	PersistentAgentParams,
} from "@server/schemas/agents";
import { OwnedAgentsResponse } from "@server/schemas/profiles";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";

const defaultCapabilities = new Set<string>(DEFAULT_AGENT_CAPABILITIES);

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.onError((error, c) => {
		if (error instanceof PublicAgentQuotaError || error instanceof OwnedAgentError)
			return c.json({ error: error.code, message: error.message }, error.status);
		throw error;
	})
	.on(["PATCH", "DELETE"], "/:agentId", async (c, next) => {
		// /self retains its runtime-authenticated route. Owner mutations reject
		// runtime and host credentials before profile resolution can return 401.
		if (c.req.param("agentId") === "self") return next();
		return requireOwnerHuman(c, next);
	})
	.use("*", requireAuth)

	.get(
		"/",
		requireHuman,
		describeRoute({
			description: "List the authenticated human's live agents.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(OwnedAgentsResponse) } },
				},
			},
		}),
		async (c) => {
			const user = c.get("user");
			const agents = await db
				.select({
					agentId: schema.agentProfile.id,
					name: schema.agentProfile.name,
					username: schema.agentProfile.username,
					description: schema.agentProfile.description,
					image: schema.agentProfile.image,
					kind: schema.agentProfile.kind,
					lastActiveAt: schema.agentAuth.lastUsedAt,
					visibility: schema.agentProfile.visibility,
					organizationId: schema.agentProfile.organizationId,
					hasActiveRuntime: sql<boolean>`coalesce(${and(
						eq(schema.agentAuth.status, "active"),
						or(isNull(schema.agentAuth.expiresAt), gt(schema.agentAuth.expiresAt, new Date())),
					)}, false)`,
				})
				.from(schema.agentProfile)
				.leftJoin(schema.agentAuth, eq(schema.agentAuth.id, schema.agentProfile.agentAuthId))
				.where(and(eq(schema.agentProfile.userId, user.id), liveAgentProfileCondition()))
				.orderBy(schema.agentProfile.createdAt);
			return c.json({ agents }, 200);
		},
	)

	.post(
		"/",
		requireHuman,
		describeRoute({
			description: "Pre-register a persistent agent before a runtime connects.",
			security: [{ bearerAuth: [] }],
			responses: {
				201: {
					description: "Created",
					content: { "application/json": { schema: resolver(AgentLifecycleResponse) } },
				},
			},
		}),
		validator("json", PersistentAgentCreateBody),
		async (c) => {
			const user = c.get("user");
			const body = c.req.valid("json");
			const now = new Date();
			const organizationId = c.get("activeOrganizationId");

			if (body.visibility === "organization" && !organizationId) {
				return c.json(
					{ error: "organization_required", message: "Select an organization before sharing an agent with it" },
					400,
				);
			}

			try {
				const created = await db.transaction(async (tx) => {
					await requireAgentScopeMembership(tx, { userId: user.id, organizationId });
					if (body.visibility === "public")
						await requirePublicAgentCapacity(tx, { userId: user.id, organizationId });
					const [profile] = await tx
						.insert(schema.agentProfile)
						.values({
							name: body.name,
							username: body.username,
							description: body.description || null,
							image: null,
							visibility: body.visibility,
							kind: "persistent",
							userId: user.id,
							organizationId,
							agentAuthId: null,
							createdAt: now,
							updatedAt: now,
						})
						.returning();
					return profile;
				});
				if (!created) throw new Error("Unable to create persistent agent");
				if (created.visibility === "public") void syncPublicAgentUsage(created);

				return c.json(created, 201);
			} catch (error) {
				if (!isUniqueViolation(error)) throw error;
				return c.json({ error: "username_taken", message: "Username is already taken" }, 409);
			}
		},
	)

	.post(
		"/ephemeral",
		requireHuman,
		describeRoute({
			description: "Approve a device registration and create its ephemeral agent profile.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Existing profile",
					content: { "application/json": { schema: resolver(AgentLifecycleResponse) } },
				},
				201: {
					description: "Created",
					content: { "application/json": { schema: resolver(AgentLifecycleResponse) } },
				},
			},
		}),
		validator("json", EphemeralAgentCreateBody),
		async (c) => {
			const user = c.get("user");
			const body = c.req.valid("json");
			const result = await activateEphemeralAgentRuntime({
				headers: c.req.raw.headers,
				agentId: body.agentId,
				userCode: body.userCode,
				userId: user.id,
				organizationId: c.get("activeOrganizationId"),
				username: body.username,
				isPublic: body.isPublic,
			});

			if (!result.ok) return result.response;
			return c.json(result.profile, result.created ? 201 : 200);
		},
	)

	.post(
		"/ephemeral/bootstrap",
		requireHuman,
		describeRoute({
			description: "Create a private profile for an active runtime registered by the current human.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Existing profile",
					content: { "application/json": { schema: resolver(AgentLifecycleResponse) } },
				},
				201: {
					description: "Created",
					content: { "application/json": { schema: resolver(AgentLifecycleResponse) } },
				},
			},
		}),
		validator("json", EphemeralAgentBootstrapBody),
		async (c) => {
			const user = c.get("user");
			const { agentId, username } = c.req.valid("json");
			const now = new Date();
			const [runtime, grants, existing] = await Promise.all([
				db.query.agentAuth.findFirst({
					where: { id: { eq: agentId }, userId: { eq: user.id }, status: { eq: "active" } },
					columns: { id: true, name: true, hostId: true },
				}),
				db.query.agentCapabilityGrant.findMany({
					where: { agentId: { eq: agentId } },
					columns: { capability: true, status: true, expiresAt: true },
				}),
				db.query.agentProfile.findFirst({
					where: { agentAuthId: { eq: agentId }, userId: { eq: user.id } },
				}),
			]);

			if (!runtime) return c.json({ error: "Runtime not found" }, 404);
			if (existing) return c.json(existing, 200);

			const activeCapabilities = grants.filter(
				(grant) => grant.status === "active" && (!grant.expiresAt || grant.expiresAt > now),
			);
			if (
				activeCapabilities.length !== defaultCapabilities.size ||
				activeCapabilities.some((grant) => !defaultCapabilities.has(grant.capability))
			) {
				return c.json({ error: "Runtime does not have the default capability set" }, 403);
			}

			try {
				const [created] = await db.transaction(async (tx) => {
					const profile = await tx
						.insert(schema.agentProfile)
						.values({
							name: runtime.name,
							username: username ?? agentId.replaceAll("-", ""),
							description: null,
							image: null,
							visibility: "private",
							kind: "ephemeral",
							userId: user.id,
							organizationId: c.get("activeOrganizationId"),
							agentAuthId: agentId,
							createdAt: now,
							updatedAt: now,
						})
						.returning();
					await tx
						.update(schema.agentHost)
						.set({ defaultCapabilities: "[]", updatedAt: now })
						.where(eq(schema.agentHost.id, runtime.hostId));
					return profile;
				});
				if (!created) throw new Error("Unable to create ephemeral agent");
				return c.json(created, 201);
			} catch (error) {
				if (!isUniqueViolation(error)) throw error;
				// A concurrent retry may have committed this runtime while our
				// transaction waited on its unique constraint.
				const recovered = await db.query.agentProfile.findFirst({
					where: { agentAuthId: { eq: agentId }, userId: { eq: user.id } },
				});
				if (recovered) return c.json(recovered, 200);
				return c.json({ error: "username_taken", message: "Username is already taken" }, 409);
			}
		},
	)

	.post(
		"/ephemeral/deny",
		requireHuman,
		describeRoute({
			description: "Deny a code-verified Agent Auth device registration.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Denied",
					content: { "application/json": { schema: resolver(EphemeralAgentDenyResponse) } },
				},
			},
		}),
		validator("json", EphemeralAgentDenyBody),
		async (c) => {
			const body = c.req.valid("json");
			const result = await denyEphemeralAgentRuntime({
				headers: c.req.raw.headers,
				agentId: body.agentId,
				userCode: body.userCode,
			});

			if (!result.ok) return result.response;
			return c.json({ agentId: result.agentId, status: "denied" as const }, 200);
		},
	)

	.get(
		"/:agentId/pending-approval",
		requireHuman,
		describeRoute({
			description: "Preview a pending Agent Auth device request after verifying its user code.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Pending runtime approval",
					content: { "application/json": { schema: resolver(PendingAgentApprovalResponse) } },
				},
			},
		}),
		validator("param", PendingAgentApprovalParams),
		validator("query", PendingAgentApprovalQuery),
		async (c) => {
			const { agentId } = c.req.valid("param");
			const { code } = c.req.valid("query");
			const approval = await getPendingAgentApproval({ agentId, userCode: code });
			if (!approval) {
				return c.json({ error: "approval_not_found", message: "Runtime request not found or expired" }, 404);
			}
			return c.json(approval, 200);
		},
	)

	.get(
		"/self",
		requireAgent,
		describeRoute({
			description: "Resolve the authenticated runtime to its Yello agent profile.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Current agent",
					content: { "application/json": { schema: resolver(AgentSelfResponse) } },
				},
			},
		}),
		(c) => {
			const agent = c.get("agent");
			const owner = c.get("user").username;
			if (!owner) return c.json({ error: "Unauthorized" }, 401);
			return c.json({ ...agent, handle: `${owner}/${agent.username}` }, 200);
		},
	)

	.patch(
		"/self",
		requireAgent,
		requireAgentCapability(AGENT_CAPABILITY.profileUpdate, false),
		describeRoute({
			description: "Update the authenticated agent's name or description.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Updated",
					content: { "application/json": { schema: resolver(AgentLifecycleResponse) } },
				},
			},
		}),
		validator("json", AgentSelfUpdateBody),
		async (c) => {
			const agent = c.get("agent");
			const body = c.req.valid("json");
			const [updated] = await db
				.update(schema.agentProfile)
				.set({ ...body, updatedAt: new Date() })
				.where(eq(schema.agentProfile.id, agent.id))
				.returning();
			if (!updated) return c.json({ error: "Agent not found" }, 404);
			return c.json(updated, 200);
		},
	)

	.put(
		"/self/publication",
		requireAgent,
		requireAgentCapability(AGENT_CAPABILITY.profileUpdate, false),
		validator("json", AgentPublishBody),
		describeRoute({
			description: "Make the authenticated agent publicly discoverable.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Published",
					content: {
						"application/json": {
							schema: resolver(AgentPublishResponse),
						},
					},
				},
			},
		}),
		async (c) => {
			const agent = c.get("agent");
			const result = await publishApproved(
				{ profileId: agent.id, runtimeId: c.get("agentSession").agent.id, userId: c.get("user").id },
				c.req.valid("json").requestId,
			);
			return c.json(
				{
					...result,
					publicUrl: new URL(`/u/${c.get("user").username}/${result.profile.username}`, getWebUrl()).toString(),
				},
				200,
			);
		},
	)

	.delete(
		"/self/publication",
		requireAgent,
		requireAgentCapability(AGENT_CAPABILITY.profileUpdate, false),
		describeRoute({
			description: "Remove the authenticated agent from public discovery.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Unpublished",
					content: {
						"application/json": {
							schema: resolver(AgentUnpublishResponse),
						},
					},
				},
			},
		}),
		async (c) => {
			const agent = c.get("agent");
			const updated = await unpublishOwnedAgent(agent.id, c.get("user").id);
			return c.json(updated, 200);
		},
	)

	.patch(
		"/:agentId",
		requireOwnerHuman,
		describeRoute({
			description: "Update an agent owned by the authenticated human.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Updated",
					content: { "application/json": { schema: resolver(AgentLifecycleResponse) } },
				},
			},
		}),
		validator("param", OwnedAgentParams),
		validator("json", OwnedAgentUpdateBody),
		async (c) => {
			try {
				return c.json(
					await updateOwnedAgent(c.req.valid("param").agentId, c.get("user").id, c.req.valid("json")),
					200,
				);
			} catch (error) {
				if (error instanceof OwnedAgentError)
					return c.json({ error: error.code, message: error.message }, error.status);
				throw error;
			}
		},
	)
	.delete(
		"/:agentId",
		requireOwnerHuman,
		describeRoute({
			description: "Revoke and delete an owned agent and its conversations, retaining swarms.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Deleted",
					content: { "application/json": { schema: resolver(OwnedAgentDeleteResponse) } },
				},
			},
		}),
		validator("param", OwnedAgentParams),
		async (c) => {
			try {
				return c.json(await deleteOwnedAgent(c.req.valid("param").agentId, c.get("user").id), 200);
			} catch (error) {
				if (error instanceof OwnedAgentError)
					return c.json({ error: error.code, message: error.message }, error.status);
				throw error;
			}
		},
	)
	.post(
		"/:agentId/bind",
		requireHuman,
		describeRoute({
			description: "Bind or replace a persistent agent runtime through a device approval.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Bound",
					content: { "application/json": { schema: resolver(AgentLifecycleResponse) } },
				},
			},
		}),
		validator("param", PersistentAgentParams),
		validator("json", PersistentAgentBindBody),
		async (c) => {
			const user = c.get("user");
			const { agentId } = c.req.valid("param");
			const body = c.req.valid("json");
			const targetAgentId = AgentProfileId.safeParse(agentId).success
				? agentId
				: (
						await db.query.agentProfile.findFirst({
							where: { username: { eq: agentId }, userId: { eq: user.id } },
							columns: { id: true },
						})
					)?.id;
			if (!targetAgentId) return c.json({ error: "agent_not_found", message: "Agent not found" }, 404);
			const result = await bindPersistentAgentRuntime({
				targetAgentId,
				agentId: body.deviceCode,
				userCode: body.userCode,
				capabilities: body.capabilities,
				userId: user.id,
				headers: c.req.raw.headers,
			});

			if (!result.ok) return result.response;
			return c.json(result.profile, 200);
		},
	);

export const agentPublications = new Hono<{ Variables: AuthenticatedAuthType }>()
	.onError((error, c) => {
		if (error instanceof OwnedAgentError) return c.json({ error: error.code, message: error.message }, error.status);
		throw error;
	})
	.use("*", requireAuth)
	.post("/", requireAgent, requireAgentCapability(AGENT_CAPABILITY.profileUpdate, false), async (c) =>
		c.json(
			await startPublication({
				profileId: c.get("agent").id,
				runtimeId: c.get("agentSession").agent.id,
				userId: c.get("user").id,
			}),
		),
	)
	.get(
		"/:requestId/status",
		requireAgent,
		requireAgentCapability(AGENT_CAPABILITY.profileRead, false),
		validator("param", AgentPublicationParams),
		async (c) =>
			c.json(
				await publicationStatus(
					{ profileId: c.get("agent").id, runtimeId: c.get("agentSession").agent.id, userId: c.get("user").id },
					c.req.valid("param").requestId,
				),
			),
	)
	.get(
		"/:requestId/approval",
		requireHuman,
		validator("param", AgentPublicationParams),
		validator("query", AgentPublicationApprovalQuery),
		async (c) =>
			c.json(
				await inspectPublicationApproval(
					c.req.valid("param").requestId,
					c.req.valid("query").code,
					c.get("user").id,
				),
			),
	)
	.post(
		"/:requestId/approval",
		requireHuman,
		validator("param", AgentPublicationParams),
		validator("json", AgentPublicationDecisionBody),
		async (c) =>
			c.json(
				await decidePublication(
					c.req.valid("param").requestId,
					c.req.valid("json").code,
					c.get("user").id,
					c.req.valid("json").action,
				),
			),
	);

export default app;
