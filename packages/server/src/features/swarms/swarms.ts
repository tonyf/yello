import type { DbTransaction, db } from "@server/db";
import * as schema from "@server/db/schema";
import { canViewResource } from "@server/features/agents/visibility";
import { loadVisibilityContext } from "@server/features/agents/visibility-context";
import { reject } from "@server/http/errors";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import { composeAgentHandle } from "@server/protocol/username";
import type { AgentProfile } from "@server/schemas/agents";
import { eq } from "drizzle-orm";

type Database = typeof db | DbTransaction;

/** Membership rows joined with the profile and owner that make up each handle. */
export const memberQuery = {
	with: {
		agent: {
			columns: { id: true, username: true, name: true, description: true, kind: true, agentAuthId: true },
			with: { user: { columns: { id: true, username: true } } },
		},
	},
	orderBy: { joinedAt: "asc", id: "asc" },
} as const;

/**
 * Load a swarm. Inside a transaction, `lock` takes the swarm row first so
 * enrollment, removal, and ending serialize on it and see committed status.
 */
export async function findSwarm(database: Database, swarmId: string, lock = false) {
	if (lock) {
		await database
			.select({ id: schema.swarm.id })
			.from(schema.swarm)
			.where(eq(schema.swarm.id, swarmId))
			.for("update");
	}
	return database.query.swarm.findFirst({ where: { id: { eq: swarmId } } });
}

export type LoadedSwarm = NonNullable<Awaited<ReturnType<typeof findSwarm>>>;

export async function findSwarmMember(database: Database, swarmId: string, agentProfileId: string) {
	return database.query.swarmMember.findFirst({
		where: { swarmId: { eq: swarmId }, agentProfileId: { eq: agentProfileId } },
		with: memberQuery.with,
	});
}

export type LoadedMember = NonNullable<Awaited<ReturnType<typeof findSwarmMember>>>;

/** Return one stable page of roster history without loading the whole swarm. */
export async function listSwarmMembers(database: Database, swarmId: string, page: number, pageSize: number) {
	const rows = await database.query.swarmMember.findMany({
		where: { swarmId: { eq: swarmId } },
		...memberQuery,
		limit: pageSize + 1,
		offset: (page - 1) * pageSize,
	});
	return {
		members: rows.slice(0, pageSize),
		pagination: { page, pageSize, hasMore: rows.length > pageSize },
	};
}

export function membershipRow({ agent: _agent, ...row }: LoadedMember) {
	return row;
}

export function memberView(member: LoadedMember) {
	const { agent, ...row } = member;
	return {
		...row,
		handle: composeAgentHandle(agent.user, agent.username),
		username: agent.username,
		name: agent.name,
		description: agent.description,
	};
}

/**
 * Resolve a profile for enrollment while holding its ephemeral runtime row.
 * Agent Auth must update that row before it emits retirement events, so the
 * lock makes enrollment happen wholly before revocation or wholly after it.
 */
export async function findLiveOwnedAgentForEnrollment(database: Database, ownerUserId: string, username: string) {
	const agent = await database.query.agentProfile.findFirst({
		where: { userId: { eq: ownerUserId }, username: { eq: username } },
		...memberQuery.with.agent,
	});
	if (!agent || agent.kind === "persistent") return agent;
	if (!agent.agentAuthId) return null;
	const [runtime] = await database
		.select({ status: schema.agentAuth.status, expiresAt: schema.agentAuth.expiresAt })
		.from(schema.agentAuth)
		.where(eq(schema.agentAuth.id, agent.agentAuthId))
		.for("update");
	if (runtime?.status !== "active" || (runtime.expiresAt && runtime.expiresAt <= new Date())) return null;
	return agent;
}

type Caller = { userId: string; agent: AgentProfile | null };

/**
 * Members and the owning account can always see a swarm. Other authenticated
 * callers use the same contact and organization visibility rules as agents.
 */
export async function loadSwarmForCaller(database: Database, swarmId: string, caller: Caller, lock = false) {
	const swarm = await findSwarm(database, swarmId, lock);
	if (!swarm) return reject(404, "swarm_not_found", "Swarm not found");
	const membership = caller.agent ? ((await findSwarmMember(database, swarmId, caller.agent.id)) ?? null) : null;
	const ownsSwarm = swarm.ownerUserId === caller.userId;
	const isActiveMember = membership?.status === "active";
	let visible = ownsSwarm || isActiveMember;
	if (!visible) {
		const context = await loadVisibilityContext([caller.userId, swarm.ownerUserId], database);
		visible = canViewResource(context, caller.userId, {
			userId: swarm.ownerUserId,
			organizationId: swarm.organizationId,
			visibility: swarm.visibility,
		});
	}
	if (!visible) return reject(404, "swarm_not_found", "Swarm not found");
	return {
		swarm,
		membership: membership ? membershipRow(membership) : null,
		canManage: caller.agent ? isActiveMember : ownsSwarm,
	};
}

type EnrollInput = { agentProfileId: string };

/**
 * Enroll a profile the swarm owner controls. An active membership is
 * idempotent. Call with a swarm loaded under lock so enrollment cannot race
 * with ending the swarm.
 */
export async function enrollSwarmMember(
	database: Database,
	swarm: Pick<LoadedSwarm, "id" | "status">,
	input: EnrollInput,
) {
	if (swarm.status !== "active") reject(409, "swarm_ended", "Swarm has ended");
	const existing = await findSwarmMember(database, swarm.id, input.agentProfileId);
	if (existing?.status === "active") {
		return { member: membershipRow(existing), created: false };
	}
	try {
		const [member] = await database
			.insert(schema.swarmMember)
			.values({ swarmId: swarm.id, ...input })
			.onConflictDoUpdate({
				target: [schema.swarmMember.swarmId, schema.swarmMember.agentProfileId],
				set: { ...input, status: "active", joinedAt: new Date(), removedAt: null },
			})
			.returning();
		if (!member) throw new Error("Unable to enroll swarm member");
		return { member, created: true };
	} catch (error) {
		if (!isUniqueViolation(error)) throw error;
		return reject(409, "swarm_member_conflict", "Agent membership changed concurrently; retry");
	}
}
