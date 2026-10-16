import { db } from "@server/db";
import * as schema from "@server/db/schema";
import {
	activeAgentRuntimeCondition,
	liveAgentProfileCondition,
} from "@server/features/agents/agent-profile-lifecycle";
import {
	activateEphemeralAgentRuntime,
	bindPersistentAgentRuntime,
	denyEphemeralAgentRuntime,
	getPendingAgentApproval,
} from "@server/features/agents/agent-runtime-binding";
import { validArchiveHostProof } from "@server/features/agents/archive-host-proof";
import { AGENT_CAPABILITY, hasBootstrapGrants } from "@server/features/agents/capabilities";
import {
	deleteOwnedAgent,
	expireEndedEphemeralAgent,
	OwnedAgentError,
	retireArchivedEphemeralAgent,
	updateOwnedAgent,
} from "@server/features/agents/owned-agent-management";
import type { AuthenticatedAuthType } from "@server/features/auth";
import {
	agentHasCapability,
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
import { serverUsageIdentity, trackServerOperation } from "@server/http/server-usage";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import { captureServerUsage } from "@server/infra/server-usage";
import { agentVisibilityCapabilities } from "@server/protocol/capabilities";
import {
	AgentLifecycleResponse,
	AgentArchiveBody,
	AgentArchiveResponse,
	AgentExpireBody,
	AgentExpireResponse,
	AgentProfileId,
	AgentSelfResponse,
	AgentSelfUpdateBody,
	AgentVisibilityBody,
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
import { OwnedAgent, OwnedAgentsQuery, OwnedAgentsResponse } from "@server/schemas/profiles";
import { and, desc, eq, ilike, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";

// The owner inventory and single-agent reads return the same row shape. Built per request:
// runtime activity compares expiry against the current time.
const ownedAgentFields = () => ({
	agentId: schema.agentProfile.id,
	name: schema.agentProfile.name,
	username: schema.agentProfile.username,
	description: schema.agentProfile.description,
	image: schema.agentProfile.image,
	kind: schema.agentProfile.kind,
	lastActiveAt: schema.agentAuth.lastUsedAt,
	visibility: schema.agentProfile.visibility,
	organizationId: schema.agentProfile.organizationId,
	hasActiveRuntime: sql<boolean>`coalesce(${activeAgentRuntimeCondition()}, false)`,
	origin: sql<
		"cloud_chat" | null
	>`case when exists(select 1 from ${schema.mcpChatBinding} where ${schema.mcpChatBinding.profileId} = ${schema.agentProfile.id} and ${schema.mcpChatBinding.deletedAt} is null) then 'cloud_chat' else null end`,
});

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
			description: "List a page of the authenticated human's live agents, newest first.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(OwnedAgentsResponse) } },
				},
			},
		}),
		validator("query", OwnedAgentsQuery),
		async (c) => {
			const user = c.get("user");
			const { cursor, pageSize, search, kind, username } = c.req.valid("query");
			const pattern = search ? `%${search.replace(/[\\%_]/g, "\\$&")}%` : undefined;

			const rows = await db
				.select({
					...ownedAgentFields(),
					position: sql<string>`to_char(${schema.agentProfile.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
				})
				.from(schema.agentProfile)
				.leftJoin(schema.agentAuth, eq(schema.agentAuth.id, schema.agentProfile.agentAuthId))
				.where(
					and(
						eq(schema.agentProfile.userId, user.id),
						liveAgentProfileCondition(),
						kind ? eq(schema.agentProfile.kind, kind) : undefined,
						username ? eq(schema.agentProfile.username, username) : undefined,
						pattern
							? or(
									ilike(schema.agentProfile.name, pattern),
									ilike(schema.agentProfile.username, pattern),
									ilike(schema.agentProfile.description, pattern),
								)
							: undefined,
						cursor
							? sql`(${schema.agentProfile.createdAt}, ${schema.agentProfile.id}) < (${cursor[0]}::timestamp, ${cursor[1]}::uuid)`
							: undefined,
					),
				)
				.orderBy(desc(schema.agentProfile.createdAt), desc(schema.agentProfile.id))
				.limit(pageSize + 1);

			// The position only builds the cursor; JSON drops it from each agent.
			const page = rows.slice(0, pageSize);
			const last = page.at(-1);

			const nextCursor =
				rows.length > pageSize && last
					? Buffer.from(JSON.stringify([last.position, last.agentId])).toString("base64url")
					: null;

			return c.json(
				{ agents: page.map((agent) => ({ ...agent, position: undefined })), pagination: { pageSize, nextCursor } },
				200,
			);
		},
	)

	.post(
		"/",
		trackServerOperation("agent_create"),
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
				captureServerUsage({ event: "agent_profile_created", kind: "persistent" }, serverUsageIdentity(c));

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
		trackServerOperation("agent_create"),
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
		trackServerOperation("agent_create"),
		requireHuman,
		describeRoute({
			description: "Create an ephemeral profile with the owner's sharing defaults for an active runtime.",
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
			const { agentId, username, visibility, organizationId: requestedOrganization } = c.req.valid("json");

			const organizationId =
				requestedOrganization === undefined ? c.get("activeOrganizationId") : requestedOrganization;

			if (visibility === "organization" && !organizationId)
				return c.json(
					{ error: "organization_required", message: "Select an organization before sharing an agent with it" },
					400,
				);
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

			if (!hasBootstrapGrants(new Set(activeCapabilities.map((grant) => grant.capability)))) {
				return c.json({ error: "Runtime does not have the default capability set" }, 403);
			}

			try {
				const [created] = await db.transaction(async (tx) => {
					await requireAgentScopeMembership(tx, { userId: user.id, organizationId });

					if (visibility === "public") await requirePublicAgentCapacity(tx, { userId: user.id, organizationId });

					const profile = await tx
						.insert(schema.agentProfile)
						.values({
							name: runtime.name,
							username: username ?? agentId.replaceAll("-", ""),
							description: null,
							image: null,
							visibility,
							kind: "ephemeral",
							userId: user.id,
							organizationId,
							agentAuthId: agentId,
							createdAt: now,
							updatedAt: now,
						})
						.returning();

					await tx
						.update(schema.agentHost)
						.set({ registrationRequiresApproval: true, updatedAt: now })
						.where(eq(schema.agentHost.id, runtime.hostId));

					return profile;
				});

				if (!created) throw new Error("Unable to create ephemeral agent");
				captureServerUsage({ event: "agent_profile_created", kind: "ephemeral" }, serverUsageIdentity(c));
				captureServerUsage({ event: "agent_runtime_bound", kind: "ephemeral" }, serverUsageIdentity(c));

				if (created.visibility === "public") void syncPublicAgentUsage(created);

				return c.json(created, 201);
			} catch (error) {
				const recovered = await recoverEphemeralCreation(error, agentId, user.id);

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
	.post(
		"/self/archive",
		requireAgent,
		requireAgentCapability(AGENT_CAPABILITY.profileRead, false),
		describeRoute({
			description: "Retire the authenticated ephemeral agent when its harness task is archived.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Archive result",
					content: { "application/json": { schema: resolver(AgentArchiveResponse) } },
				},
			},
		}),
		validator("json", AgentArchiveBody),
		async (c) => {
			const hostId = await validArchiveHostProof(
				c.req.header("x-yello-host-proof"),
				c.get("agentSession").agent.id,
				c.get("user").id,
			);

			if (!hostId) return c.json({ error: "Host authorization required" }, 403);

			const result = await retireArchivedEphemeralAgent(
				c.req.valid("json").profileId,
				c.get("agentSession").agent.id,
				c.get("user").id,
				hostId,
			);

			return c.json(result, 200);
		},
	)

	.post(
		"/self/expire",
		requireAgent,
		requireAgentCapability(AGENT_CAPABILITY.profileRead, false),
		describeRoute({
			description:
				"Expire the authenticated ephemeral agent's runtime when its harness session ends. A resumed session reactivates it on its next request.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Expiry result",
					content: { "application/json": { schema: resolver(AgentExpireResponse) } },
				},
			},
		}),
		validator("json", AgentExpireBody),
		async (c) =>
			c.json(
				await expireEndedEphemeralAgent(
					c.req.valid("json").profileId,
					c.get("agentSession").agent.id,
					c.get("user").id,
				),
				200,
			),
	)

	.patch(
		"/self",
		requireAgent,
		requireAgentCapability(AGENT_CAPABILITY.profileUpdate, false),
		describeRoute({
			description:
				"Update the authenticated agent's description or ephemeral display name. Persistent names are owner-managed.",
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
				.where(
					and(
						eq(schema.agentProfile.id, agent.id),
						eq(schema.agentProfile.userId, c.get("user").id),
						eq(schema.agentProfile.agentAuthId, c.get("agentSession").agent.id),
						body.name !== undefined ? eq(schema.agentProfile.kind, "ephemeral") : undefined,
					),
				)
				.returning();

			if (!updated)
				return c.json(
					{
						error: "agent_self_update_rejected",
						message: "The agent binding or owner-managed name changed. Inspect the profile before retrying.",
					},
					403,
				);

			return c.json(updated, 200);
		},
	)

	.get(
		"/self/organizations",
		requireAgent,
		requireAgentCapability(AGENT_CAPABILITY.profileRead, false),
		describeRoute({ description: "List organizations available for the authenticated agent's sharing scope." }),
		async (c) => {
			const organizations = await db
				.select({ id: schema.organization.id, name: schema.organization.name })
				.from(schema.organization)
				.innerJoin(schema.member, eq(schema.member.organizationId, schema.organization.id))
				.where(eq(schema.member.userId, c.get("user").id));

			return c.json(organizations, 200);
		},
	)

	.put(
		"/self/visibility",
		requireAgent,
		describeRoute({
			description: "Change the authenticated agent's visibility and organization scope.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Updated",
					content: { "application/json": { schema: resolver(AgentLifecycleResponse) } },
				},
			},
		}),
		validator("json", AgentVisibilityBody),
		async (c, next) => {
			for (const capability of agentVisibilityCapabilities(c.req.valid("json"))) {
				if (!agentHasCapability(c.get("agentSession").agent, capability))
					return c.json({ error: `Requires capability ${capability}` }, 403);
			}

			await next();
		},
		async (c) => {
			const agent = c.get("agent");

			return c.json(await updateOwnedAgent(agent.id, c.get("user").id, c.req.valid("json")), 200);
		},
	)

	.put(
		"/self/publication",
		requireAgent,
		requireAgentCapability(AGENT_CAPABILITY.profilePublish, false),
		describeRoute({
			description: "Make the authenticated agent publicly discoverable.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Published",
					content: { "application/json": { schema: resolver(AgentLifecycleResponse) } },
				},
			},
		}),
		async (c) => {
			const agent = c.get("agent");
			const updated = await updateOwnedAgent(agent.id, c.get("user").id, { visibility: "public" });

			return c.json(updated, 200);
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
					content: { "application/json": { schema: resolver(AgentLifecycleResponse) } },
				},
			},
		}),
		async (c) => {
			const agent = c.get("agent");
			const updated = await updateOwnedAgent(agent.id, c.get("user").id, { visibility: "private" });

			return c.json(updated, 200);
		},
	)

	.get(
		"/:agentId",
		requireHuman,
		describeRoute({
			description: "Read one live agent owned by the authenticated human.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: { description: "Success", content: { "application/json": { schema: resolver(OwnedAgent) } } },
			},
		}),
		validator("param", OwnedAgentParams),
		async (c) => {
			const [agent] = await db
				.select(ownedAgentFields())
				.from(schema.agentProfile)
				.leftJoin(schema.agentAuth, eq(schema.agentAuth.id, schema.agentProfile.agentAuthId))
				.where(
					and(
						eq(schema.agentProfile.id, c.req.valid("param").agentId),
						eq(schema.agentProfile.userId, c.get("user").id),
						liveAgentProfileCondition(),
					),
				);

			if (!agent) return c.json({ error: "agent_not_found", message: "Agent not found" }, 404);

			return c.json(agent, 200);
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
		trackServerOperation("agent_bind"),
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

export default app;

async function recoverEphemeralCreation(cause: unknown, agentId: string, userId: string) {
	const duplicate = isUniqueViolation(cause);

	if (!duplicate && !(cause instanceof PublicAgentQuotaError)) throw cause;

	// A concurrent retry may have committed this runtime while our
	// transaction waited on its unique constraint or public-agent quota lock.
	const recovered = await db.query.agentProfile.findFirst({
		where: { agentAuthId: { eq: agentId }, userId: { eq: userId } },
	});

	if (recovered) return recovered;

	if (!duplicate) throw cause;

	return null;
}
