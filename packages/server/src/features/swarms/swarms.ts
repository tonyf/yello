import type { DbTransaction, db } from "@server/db";
import * as schema from "@server/db/schema";
import { reject } from "@server/http/errors";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import type { AgentProfile } from "@server/schemas/agents";
import type { SwarmMemberKind } from "@server/schemas/swarms";
import { and, eq, inArray, ne } from "drizzle-orm";

export const MAX_SWARM_WORKERS = 32;

type Database = typeof db | DbTransaction;

/** Membership rows joined with the profile and owner that make up each handle. */
export const memberQuery = {
	with: {
		agent: {
			columns: { id: true, username: true, name: true, description: true, kind: true, agentAuthId: true },
			with: { user: { columns: { id: true, username: true } } },
		},
	},
	orderBy: { joinedAt: "asc" },
} as const;

/**
 * Load a swarm with its members. Inside a transaction, `lock` takes the swarm
 * row first so enrollment, removal, and ending serialize on it and their
 * status and worker-count checks see committed state.
 */
export async function findSwarm(database: Database, swarmId: string, lock = false) {
	if (lock) {
		await database
			.select({ id: schema.swarm.id })
			.from(schema.swarm)
			.where(eq(schema.swarm.id, swarmId))
			.for("update");
	}
	return database.query.swarm.findFirst({ where: { id: { eq: swarmId } }, with: { members: memberQuery } });
}

export type LoadedSwarm = NonNullable<Awaited<ReturnType<typeof findSwarm>>>;
export type LoadedMember = LoadedSwarm["members"][number];

/** Owners always carry a username in practice; the id is a typed fallback. */
export function composeHandle(owner: { id: string; username: string | null } | null, username: string, userId = "") {
	return `${owner?.username ?? owner?.id ?? userId}/${username}`;
}

export function membershipRow({ agent: _agent, ...row }: LoadedMember) {
	return row;
}

export function memberView(member: LoadedMember) {
	const { agent, ...row } = member;
	return {
		...row,
		handle: composeHandle(agent.user, agent.username),
		username: agent.username,
		name: agent.name,
		description: agent.description,
	};
}

type Caller = { userId: string; agent: AgentProfile | null };

/**
 * The swarm as one caller sees it. A human sees the swarms it owns; an agent
 * sees only swarms it is an active member of, so a same-owner agent cannot
 * browse by id. Orchestrators and the owner may manage.
 */
export async function loadSwarmForCaller(database: Database, swarmId: string, caller: Caller, lock = false) {
	const swarm = await findSwarm(database, swarmId, lock);
	const membership = swarm?.members.find((member) => member.agentProfileId === caller.agent?.id) ?? null;
	const visible = caller.agent ? membership?.status === "active" : swarm?.ownerUserId === caller.userId;
	if (!swarm || !visible) return reject(404, "swarm_not_found", "Swarm not found");
	const { members, ...record } = swarm;
	return {
		swarm: record,
		members,
		membership: membership ? membershipRow(membership) : null,
		canManage: !caller.agent || (membership?.kind === "orchestrator" && membership.status === "active"),
	};
}

type EnrollInput = { agentProfileId: string; role: string; kind: SwarmMemberKind; createdBySwarm: boolean };

/**
 * Enroll a profile the swarm owner controls. Idempotent for an active member
 * that already holds the role; the partial unique indexes reject every other
 * overlap, so no pre-checks are needed beyond the worker limit. Call with a
 * swarm loaded under lock.
 */
export async function enrollSwarmMember(
	database: Database,
	swarm: Pick<LoadedSwarm, "id" | "status">,
	members: LoadedMember[],
	input: EnrollInput,
) {
	if (swarm.status !== "active") reject(409, "swarm_ended", "Swarm has ended");
	const existing = members.find((member) => member.agentProfileId === input.agentProfileId);
	if (existing?.status === "active") {
		if (existing.role === input.role && existing.kind === input.kind) {
			return { member: membershipRow(existing), created: false };
		}
		reject(409, "swarm_member_conflict", "Agent is already an active member with a different role");
	}
	const workers = members.filter((member) => member.kind === "worker" && member.status === "active").length;
	if (input.kind === "worker" && workers >= MAX_SWARM_WORKERS) {
		reject(409, "swarm_full", `A swarm can have at most ${MAX_SWARM_WORKERS} active workers`);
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
		return reject(409, "swarm_member_conflict", "The role is taken or the agent is already a worker elsewhere");
	}
}

/**
 * Revoke the runtimes of ephemeral workers the swarm created, in the same
 * transaction as the membership change so neither commits without the other.
 * Agent Auth's revoke endpoint lets an agent revoke only itself, so this
 * applies the same row changes directly; the profiles stay (they have a
 * membership) and query-time filtering hides them. Returns the runtime count.
 */
export async function revokeCreatedWorkers(database: Database, members: LoadedMember[]): Promise<number> {
	const ids = members
		.filter((member) => member.createdBySwarm && member.kind === "worker" && member.agent.kind === "ephemeral")
		.flatMap((member) => (member.agent.agentAuthId ? [member.agent.agentAuthId] : []));
	if (ids.length === 0) return 0;
	const now = new Date();
	await database
		.update(schema.agentAuth)
		.set({ status: "revoked", publicKey: "", kid: null, updatedAt: now })
		.where(and(inArray(schema.agentAuth.id, ids), ne(schema.agentAuth.status, "revoked")));
	await database
		.update(schema.agentCapabilityGrant)
		.set({ status: "revoked", updatedAt: now })
		.where(and(inArray(schema.agentCapabilityGrant.agentId, ids), ne(schema.agentCapabilityGrant.status, "revoked")));
	return ids.length;
}
