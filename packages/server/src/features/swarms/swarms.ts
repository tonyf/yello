import type { DbTransaction } from "@server/db";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { swarmNameCandidate, USERNAME_ATTEMPT_LIMIT } from "@server/features/agents/username-generation";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import type { AgentProfile } from "@server/schemas/agents";
import type { SwarmMemberKind, SwarmMemberView, SwarmMembership } from "@server/schemas/swarms";
import { and, count, eq, inArray } from "drizzle-orm";
import { revokeAgentRuntimes } from "../agents/runtime-revocation";

type Database = typeof db | DbTransaction;

export type SwarmRecord = typeof schema.swarm.$inferSelect;
export type SwarmMemberRecord = typeof schema.swarmMember.$inferSelect;

export const MAX_SWARM_WORKERS = 32;
export const ORCHESTRATOR_ROLE = "orchestrator";

export type SwarmFailure = { ok: false; error: string; message: string; status: 403 | 404 | 409 };
export type SwarmResult<T> = ({ ok: true } & T) | SwarmFailure;

function failure(error: string, message: string, status: SwarmFailure["status"]): SwarmFailure {
	return { ok: false, error, message, status };
}

/** The Yello handle for an agent. Owners always carry a username in practice; the id is a typed fallback. */
export function composeHandle(owner: { username: string | null; id: string }, username: string): string {
	return `${owner.username ?? owner.id}/${username}`;
}

export function toMembership(member: SwarmMemberRecord): SwarmMembership {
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

export function canManageSwarm(caller: { agent: AgentProfile | null }, membership: SwarmMemberRecord | null): boolean {
	if (!caller.agent) return true;
	return membership?.kind === "orchestrator" && membership.status === "active";
}

type CreateSwarmInput = {
	ownerUserId: string;
	name?: string;
	creator: AgentProfile | null;
};

/**
 * Create a swarm and, for an agent creator, enroll it as the orchestrator. A
 * generated name retries on collision; a caller-supplied name reports the clash.
 */
export async function createSwarm(input: CreateSwarmInput): Promise<SwarmResult<{ swarm: SwarmRecord; membership: SwarmMemberRecord | null }>> {
	const attempts = input.name ? 1 : USERNAME_ATTEMPT_LIMIT;
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		const name = input.name ?? swarmNameCandidate(attempt);
		try {
			return await db.transaction(async (tx) => {
				const [swarm] = await tx
					.insert(schema.swarm)
					.values({ ownerUserId: input.ownerUserId, name, createdBy: input.creator?.id ?? null })
					.returning();
				if (!swarm) throw new Error("Unable to create swarm");
				if (!input.creator) return { ok: true as const, swarm, membership: null };
				const [membership] = await tx
					.insert(schema.swarmMember)
					.values({
						swarmId: swarm.id,
						agentProfileId: input.creator.id,
						ownerUserId: input.ownerUserId,
						kind: "orchestrator",
						role: ORCHESTRATOR_ROLE,
						createdBySwarm: false,
					})
					.returning();
				if (!membership) throw new Error("Unable to enroll the swarm creator");
				return { ok: true as const, swarm, membership };
			});
		} catch (error) {
			if (!isUniqueViolation(error)) throw error;
			if (input.name) return failure("swarm_name_taken", "An active swarm with this name already exists", 409);
		}
	}
	return failure("swarm_name_taken", "Unable to allocate a swarm name", 409);
}

type SwarmCaller = { userId: string; agent: AgentProfile | null };

/**
 * Load a swarm the caller may see: the owning human, or an agent with an
 * active membership. Anything else is reported as not found.
 */
export async function loadSwarmForCaller(
	swarmId: string,
	caller: SwarmCaller,
): Promise<SwarmResult<{ swarm: SwarmRecord; membership: SwarmMemberRecord | null }>> {
	const swarm = await db.query.swarm.findFirst({ where: { id: { eq: swarmId } } });
	if (!swarm) return failure("swarm_not_found", "Swarm not found", 404);

	const membership = caller.agent
		? ((await db.query.swarmMember.findFirst({
				where: { swarmId: { eq: swarm.id }, agentProfileId: { eq: caller.agent.id } },
			})) ?? null)
		: null;

	const isOwner = swarm.ownerUserId === caller.userId;
	if (caller.agent && membership?.status !== "active" && !isOwner) {
		return failure("swarm_not_found", "Swarm not found", 404);
	}
	if (!caller.agent && !isOwner) return failure("swarm_not_found", "Swarm not found", 404);
	return { ok: true, swarm, membership };
}

export async function findSwarmMember(swarmId: string, agentProfileId: string): Promise<SwarmMemberRecord | null> {
	return (
		(await db.query.swarmMember.findFirst({
			where: { swarmId: { eq: swarmId }, agentProfileId: { eq: agentProfileId } },
		})) ?? null
	);
}

export async function listSwarmMembers(swarmId: string): Promise<SwarmMemberView[]> {
	const rows = await db
		.select({
			member: schema.swarmMember,
			profile: {
				id: schema.agentProfile.id,
				username: schema.agentProfile.username,
				name: schema.agentProfile.name,
				description: schema.agentProfile.description,
				retiredAt: schema.agentProfile.retiredAt,
			},
			owner: { id: schema.user.id, username: schema.user.username },
		})
		.from(schema.swarmMember)
		.innerJoin(schema.agentProfile, eq(schema.agentProfile.id, schema.swarmMember.agentProfileId))
		.innerJoin(schema.user, eq(schema.user.id, schema.agentProfile.userId))
		.where(eq(schema.swarmMember.swarmId, swarmId))
		.orderBy(schema.swarmMember.joinedAt);

	return rows.map(({ member, profile, owner }) => ({
		agentProfileId: profile.id,
		handle: composeHandle(owner, profile.username),
		username: profile.username,
		name: profile.name,
		description: profile.description,
		role: member.role,
		kind: member.kind,
		status: member.status,
		createdBySwarm: member.createdBySwarm,
		joinedAt: member.joinedAt.toISOString(),
		retiredAt: profile.retiredAt?.toISOString() ?? null,
	}));
}

type EnrollInput = {
	database?: Database;
	swarm: SwarmRecord;
	agentProfileId: string;
	role: string;
	kind: SwarmMemberKind;
	createdBySwarm: boolean;
};

/**
 * Enroll a profile the swarm owner controls. Idempotent for an active member
 * that already holds the requested role; every other overlap is a conflict.
 */
export async function enrollSwarmMember(
	input: EnrollInput,
): Promise<SwarmResult<{ member: SwarmMemberRecord; created: boolean }>> {
	const database = input.database ?? db;
	if (input.swarm.status !== "active") return failure("swarm_ended", "Swarm has ended", 409);

	const [profile] = await database
		.select({ id: schema.agentProfile.id, userId: schema.agentProfile.userId })
		.from(schema.agentProfile)
		.where(eq(schema.agentProfile.id, input.agentProfileId))
		.limit(1);
	if (!profile) return failure("agent_not_found", "Agent not found", 404);
	if (profile.userId !== input.swarm.ownerUserId) {
		return failure("not_owned", "Only agents owned by the swarm owner can be enrolled", 403);
	}

	const [existing] = await database
		.select()
		.from(schema.swarmMember)
		.where(
			and(eq(schema.swarmMember.swarmId, input.swarm.id), eq(schema.swarmMember.agentProfileId, input.agentProfileId)),
		)
		.limit(1);
	if (existing?.status === "active") {
		if (existing.role === input.role && existing.kind === input.kind) return { ok: true, member: existing, created: false };
		return failure("swarm_member_conflict", "Agent is already an active member with a different role", 409);
	}

	const [roleHolder] = await database
		.select({ id: schema.swarmMember.id })
		.from(schema.swarmMember)
		.where(
			and(
				eq(schema.swarmMember.swarmId, input.swarm.id),
				eq(schema.swarmMember.role, input.role),
				eq(schema.swarmMember.status, "active"),
			),
		)
		.limit(1);
	if (roleHolder) return failure("swarm_role_taken", "An active member already holds this role", 409);

	if (input.kind === "worker") {
		const [elsewhere] = await database
			.select({ id: schema.swarmMember.id })
			.from(schema.swarmMember)
			.where(
				and(
					eq(schema.swarmMember.agentProfileId, input.agentProfileId),
					eq(schema.swarmMember.kind, "worker"),
					eq(schema.swarmMember.status, "active"),
				),
			)
			.limit(1);
		if (elsewhere) return failure("worker_busy", "Agent is already an active worker in another swarm", 409);

		const [workers] = await database
			.select({ total: count() })
			.from(schema.swarmMember)
			.where(
				and(
					eq(schema.swarmMember.swarmId, input.swarm.id),
					eq(schema.swarmMember.kind, "worker"),
					eq(schema.swarmMember.status, "active"),
				),
			);
		if ((workers?.total ?? 0) >= MAX_SWARM_WORKERS) {
			return failure("swarm_full", `A swarm can have at most ${MAX_SWARM_WORKERS} active workers`, 409);
		}
	}

	try {
		if (existing) {
			const [member] = await database
				.update(schema.swarmMember)
				.set({
					role: input.role,
					kind: input.kind,
					createdBySwarm: input.createdBySwarm,
					status: "active",
					joinedAt: new Date(),
					removedAt: null,
				})
				.where(eq(schema.swarmMember.id, existing.id))
				.returning();
			if (!member) throw new Error("Unable to re-enroll swarm member");
			return { ok: true, member, created: true };
		}
		const [member] = await database
			.insert(schema.swarmMember)
			.values({
				swarmId: input.swarm.id,
				agentProfileId: input.agentProfileId,
				ownerUserId: input.swarm.ownerUserId,
				kind: input.kind,
				role: input.role,
				createdBySwarm: input.createdBySwarm,
			})
			.returning();
		if (!member) throw new Error("Unable to enroll swarm member");
		return { ok: true, member, created: true };
	} catch (error) {
		if (!isUniqueViolation(error)) throw error;
		return failure("swarm_member_conflict", "Swarm membership changed; try again", 409);
	}
}

async function runtimeIdsForProfiles(profileIds: string[]): Promise<string[]> {
	if (profileIds.length === 0) return [];
	const rows = await db
		.select({ agentAuthId: schema.agentProfile.agentAuthId })
		.from(schema.agentProfile)
		.where(and(inArray(schema.agentProfile.id, profileIds), eq(schema.agentProfile.kind, "ephemeral")));
	return rows.map((row) => row.agentAuthId).filter((id): id is string => id !== null);
}

/** Mark one member removed or left, revoking its runtime when the swarm created it. */
export async function removeSwarmMember(
	member: SwarmMemberRecord,
	status: "removed" | "left",
): Promise<{ runtimeRevoked: boolean }> {
	await db
		.update(schema.swarmMember)
		.set({ status, removedAt: new Date() })
		.where(and(eq(schema.swarmMember.id, member.id), eq(schema.swarmMember.status, "active")));

	if (!member.createdBySwarm || member.kind !== "worker") return { runtimeRevoked: false };
	const runtimes = await runtimeIdsForProfiles([member.agentProfileId]);
	await revokeAgentRuntimes(runtimes);
	return { runtimeRevoked: runtimes.length > 0 };
}

/** End a swarm: every active member is removed and swarm-created worker runtimes are revoked. */
export async function endSwarm(
	swarm: SwarmRecord,
): Promise<{ swarm: SwarmRecord; removedMembers: number; revokedRuntimes: number }> {
	const now = new Date();
	const active = await db
		.select()
		.from(schema.swarmMember)
		.where(and(eq(schema.swarmMember.swarmId, swarm.id), eq(schema.swarmMember.status, "active")));

	const ended = await db.transaction(async (tx) => {
		await tx
			.update(schema.swarmMember)
			.set({ status: "removed", removedAt: now })
			.where(and(eq(schema.swarmMember.swarmId, swarm.id), eq(schema.swarmMember.status, "active")));
		const [updated] = await tx
			.update(schema.swarm)
			.set({ status: "ended", endedAt: now, updatedAt: now })
			.where(eq(schema.swarm.id, swarm.id))
			.returning();
		return updated ?? { ...swarm, status: "ended" as const, endedAt: now, updatedAt: now };
	});

	const createdWorkers = active.filter((member) => member.createdBySwarm && member.kind === "worker");
	const runtimes = await runtimeIdsForProfiles(createdWorkers.map((member) => member.agentProfileId));
	await revokeAgentRuntimes(runtimes);

	return { swarm: ended, removedMembers: active.length, revokedRuntimes: runtimes.length };
}

type SwarmStatusFilter = "active" | "ended" | "all";

export async function swarmsForOwner(
	userId: string,
	status: SwarmStatusFilter,
): Promise<Array<{ swarm: SwarmRecord; membership: null }>> {
	const rows = await db.query.swarm.findMany({
		where: status === "all" ? { ownerUserId: { eq: userId } } : { ownerUserId: { eq: userId }, status: { eq: status } },
		orderBy: { createdAt: "desc" },
	});
	return rows.map((swarm) => ({ swarm, membership: null }));
}

export async function swarmsForAgent(
	agentProfileId: string,
	status: SwarmStatusFilter,
): Promise<Array<{ swarm: SwarmRecord; membership: SwarmMemberRecord }>> {
	const rows = await db
		.select({ swarm: schema.swarm, member: schema.swarmMember })
		.from(schema.swarmMember)
		.innerJoin(schema.swarm, eq(schema.swarm.id, schema.swarmMember.swarmId))
		.where(
			and(
				eq(schema.swarmMember.agentProfileId, agentProfileId),
				eq(schema.swarmMember.status, "active"),
				...(status === "all" ? [] : [eq(schema.swarm.status, status)]),
			),
		)
		.orderBy(schema.swarm.createdAt);
	return rows.map(({ swarm, member }) => ({ swarm, membership: member }));
}

/** Active members of one active swarm may chat regardless of owner or visibility. */
export async function areActiveSwarmPeers(agentAId: string, agentBId: string): Promise<boolean> {
	const rows = await db
		.select({ swarmId: schema.swarmMember.swarmId })
		.from(schema.swarmMember)
		.innerJoin(schema.swarm, eq(schema.swarm.id, schema.swarmMember.swarmId))
		.where(
			and(
				inArray(schema.swarmMember.agentProfileId, [agentAId, agentBId]),
				eq(schema.swarmMember.status, "active"),
				eq(schema.swarm.status, "active"),
			),
		);
	const bySwarm = new Map<string, number>();
	for (const row of rows) bySwarm.set(row.swarmId, (bySwarm.get(row.swarmId) ?? 0) + 1);
	return [...bySwarm.values()].some((members) => members >= 2);
}
