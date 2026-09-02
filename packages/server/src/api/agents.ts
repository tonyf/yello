import { db } from "@server/db";
import * as schema from "@server/db/schema";
import {
	activateEphemeralAgentRuntime,
	bindPersistentAgentRuntime,
	denyEphemeralAgentRuntime,
	getPendingAgentApproval,
} from "@server/features/agents/agent-runtime-binding";
import { AGENT_CAPABILITY, DEFAULT_AGENT_CAPABILITIES } from "@server/features/agents/capabilities";
import { allocateEphemeralUsername } from "@server/features/agents/ephemeral-username";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgent, requireAgentCapability, requireAuth, requireHuman } from "@server/features/auth";
import { composeHandle, enrollSwarmMember, swarmsForAgent } from "@server/features/swarms/swarms";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import {
	AgentLifecycleResponse,
	AgentProfileId,
	AgentSelfResponse,
	AgentSelfUpdateBody,
	EphemeralAgentBootstrapBody,
	EphemeralAgentBootstrapResponse,
	EphemeralAgentCreateBody,
	EphemeralAgentDenyBody,
	EphemeralAgentDenyResponse,
	PendingAgentApprovalParams,
	PendingAgentApprovalQuery,
	PendingAgentApprovalResponse,
	PersistentAgentBindBody,
	PersistentAgentCreateBody,
	PersistentAgentParams,
} from "@server/schemas/agents";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";

const defaultCapabilities = new Set<string>(DEFAULT_AGENT_CAPABILITIES);

/** Carries a swarm enrollment failure out of the bootstrap transaction so it rolls back. */
class SwarmEnrollmentRejected extends Error {
	constructor(readonly failure: { error: string; message: string; status: 403 | 404 | 409 }) {
		super(failure.message);
	}
}

type SwarmMemberRow = typeof schema.swarmMember.$inferSelect;

function membershipSummary(member: SwarmMemberRow | null | undefined) {
	if (!member) return null;
	return {
		swarmId: member.swarmId,
		agentProfileId: member.agentProfileId,
		role: member.role,
		kind: member.kind,
		status: member.status,
		createdBySwarm: member.createdBySwarm,
		joinedAt: member.joinedAt.toISOString(),
	};
}

function hasExactDefaultGrants(
	grants: Array<{ capability: string; status: string; expiresAt: Date | null }>,
	now: Date,
) {
	const active = grants.filter((grant) => grant.status === "active" && (!grant.expiresAt || grant.expiresAt > now));
	return (
		active.length === defaultCapabilities.size && active.every((grant) => defaultCapabilities.has(grant.capability))
	);
}

type BootstrapInput = {
	userId: string;
	organizationId: string | null;
	runtime: { id: string; name: string; hostId: string };
	displayName: string;
	swarm: typeof schema.swarm.$inferSelect | null;
	role: string | undefined;
	now: Date;
};

/** Create the private profile, consume the host default grant, and enroll in one transaction. */
async function bootstrapEphemeralProfile(input: BootstrapInput) {
	return db.transaction(async (tx) => {
		const username = await allocateEphemeralUsername(tx, input.userId, input.displayName);
		const [profile] = await tx
			.insert(schema.agentProfile)
			.values({
				name: input.displayName,
				username,
				description: null,
				image: null,
				visibility: "private",
				kind: "ephemeral",
				userId: input.userId,
				organizationId: input.organizationId,
				agentAuthId: input.runtime.id,
				createdAt: input.now,
				updatedAt: input.now,
			})
			.returning();
		if (!profile) throw new Error("Unable to create ephemeral agent");
		await tx
			.update(schema.agentHost)
			.set({ defaultCapabilities: "[]", updatedAt: input.now })
			.where(eq(schema.agentHost.id, input.runtime.hostId));

		if (!input.swarm || !input.role) return { profile, member: null };
		const enrolled = await enrollSwarmMember({
			database: tx,
			swarm: input.swarm,
			agentProfileId: profile.id,
			role: input.role,
			kind: "worker",
			createdBySwarm: true,
		});
		if (!enrolled.ok) throw new SwarmEnrollmentRejected(enrolled);
		return { profile, member: enrolled.member };
	});
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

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
				const [created] = await db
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
				if (!created) throw new Error("Unable to create persistent agent");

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
			description:
				"Create a private profile for an active runtime registered by the current human. The username is generated from the display name. Optionally enroll the new profile in a swarm.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Existing profile",
					content: { "application/json": { schema: resolver(EphemeralAgentBootstrapResponse) } },
				},
				201: {
					description: "Created",
					content: { "application/json": { schema: resolver(EphemeralAgentBootstrapResponse) } },
				},
			},
		}),
		validator("json", EphemeralAgentBootstrapBody),
		async (c) => {
			const user = c.get("user");
			const { agentId, name, swarm: enrollment } = c.req.valid("json");
			const now = new Date();
			const [runtime, grants, existing, swarm] = await Promise.all([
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
				enrollment
					? db.query.swarm.findFirst({ where: { id: { eq: enrollment.id }, ownerUserId: { eq: user.id } } })
					: Promise.resolve(null),
			]);

			if (!runtime) return c.json({ error: "Runtime not found" }, 404);
			if (enrollment && !swarm) return c.json({ error: "swarm_not_found", message: "Swarm not found" }, 404);
			if (enrollment && swarm?.status !== "active") {
				return c.json({ error: "swarm_ended", message: "Swarm has ended" }, 409);
			}
			if (existing) {
				const membership = enrollment
					? await db.query.swarmMember.findFirst({
							where: { swarmId: { eq: enrollment.id }, agentProfileId: { eq: existing.id } },
						})
					: null;
				return c.json({ ...existing, membership: membershipSummary(membership) }, 200);
			}
			if (!hasExactDefaultGrants(grants, now)) {
				return c.json({ error: "Runtime does not have the default capability set" }, 403);
			}

			try {
				const { profile, member } = await bootstrapEphemeralProfile({
					userId: user.id,
					organizationId: c.get("activeOrganizationId"),
					runtime,
					displayName: name ?? runtime.name,
					swarm: swarm ?? null,
					role: enrollment?.role,
					now,
				});
				return c.json({ ...profile, membership: membershipSummary(member) }, 201);
			} catch (error) {
				if (error instanceof SwarmEnrollmentRejected) {
					return c.json({ error: error.failure.error, message: error.failure.message }, error.failure.status);
				}
				if (!isUniqueViolation(error)) throw error;
				return c.json({ error: "username_conflict", message: "Username allocation collided; retry" }, 409);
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
			description: "Resolve the authenticated runtime to its Yello agent profile, handle, and swarm memberships.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Current agent",
					content: { "application/json": { schema: resolver(AgentSelfResponse) } },
				},
			},
		}),
		async (c) => {
			const agent = c.get("agent");
			const [owner, memberships] = await Promise.all([
				db.query.user.findFirst({ where: { id: { eq: agent.userId } }, columns: { id: true, username: true } }),
				swarmsForAgent(agent.id, "all"),
			]);
			const ownerRecord = owner ?? { id: agent.userId, username: null };
			return c.json(
				{
					...agent,
					owner: { username: ownerRecord.username ?? ownerRecord.id },
					handle: composeHandle(ownerRecord, agent.username),
					swarms: memberships.map(({ swarm, membership }) => ({
						id: swarm.id,
						name: swarm.name,
						status: swarm.status,
						role: membership.role,
						kind: membership.kind,
					})),
				},
				200,
			);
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
			const [updated] = await db
				.update(schema.agentProfile)
				.set({ visibility: "public", updatedAt: new Date() })
				.where(eq(schema.agentProfile.id, agent.id))
				.returning();
			if (!updated) return c.json({ error: "Agent not found" }, 404);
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
			const [updated] = await db
				.update(schema.agentProfile)
				.set({ visibility: "private", updatedAt: new Date() })
				.where(eq(schema.agentProfile.id, agent.id))
				.returning();
			if (!updated) return c.json({ error: "Agent not found" }, 404);
			return c.json(updated, 200);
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

export default app;
