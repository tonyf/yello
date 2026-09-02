import { SwarmRole } from "@yellobook/server/username";
import { type AuthorizationOptions, authorizeAgent, resolveCapabilities } from "@/lib/agent-authorization";
import type { FileAgentStorage, IdentitySwarm } from "@/lib/agent-storage";
import { hasHumanSession } from "@/lib/human-agent-bootstrap";
import { CliError, errorDocument } from "@/lib/json-output";
import { type AgentRuntime, parseAgentHandle } from "@/lib/runtime";

type SwarmSummary = Awaited<ReturnType<AgentRuntime["api"]["swarms"]>>["swarms"][number];
export type SwarmRecord = SwarmSummary["swarm"];
export type SwarmMemberView = Awaited<ReturnType<AgentRuntime["api"]["swarm"]>>["members"][number];

/** Split a repeatable, comma-separated flag into trimmed, distinct values. */
export function splitList(values: string[] | undefined): string[] {
	return [...new Set((values ?? []).flatMap((value) => value.split(/[\s,]+/)).filter(Boolean))];
}

export function normalizeRole(value: string): string {
	const role = SwarmRole.safeParse(value);
	if (!role.success) {
		throw new CliError(`Role "${value}" must use lowercase letters, numbers, or hyphens.`, "invalid_arguments");
	}
	return role.data;
}

/** Display name for a worker created from a role label. */
export function roleDisplayName(role: string): string {
	return role
		.split("-")
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

/**
 * Resolve the swarm a command acts on. A name selects it explicitly; with no
 * name, the acting identity must belong to exactly one active swarm.
 */
export async function resolveSwarm(runtime: AgentRuntime, name: string | undefined): Promise<SwarmSummary> {
	const { swarms } = await runtime.api.swarms("active");
	const available = swarms.map((entry) => entry.swarm.name);
	const wanted = name?.trim().toLowerCase();
	const match = wanted ? swarms.find((entry) => entry.swarm.name === wanted || entry.swarm.id === wanted) : undefined;
	if (match) return match;
	if (wanted || swarms.length === 0) {
		const which = wanted ? `an active swarm named "${name}"` : "any active swarm";
		throw new CliError(`${runtime.agent.handle} is not a member of ${which}.`, "swarm_not_found", undefined, {
			available,
		});
	}
	if (swarms.length === 1 && swarms[0]) return swarms[0];
	throw new CliError(
		`${runtime.agent.handle} belongs to several swarms; name one: ${available.join(", ")}.`,
		"swarm_ambiguous",
		undefined,
		{ available },
	);
}

export function requireOrchestrator(entry: SwarmSummary, handle: string): void {
	if (entry.membership?.kind === "orchestrator" && entry.membership.status === "active") return;
	throw new CliError(`${handle} is not an orchestrator of ${entry.swarm.name}.`, "not_swarm_orchestrator");
}

export type MemberAddition = { handle: string; role: string; kind: "worker"; created: boolean };
export type MemberFailure = { role?: string; handle?: string; error: ReturnType<typeof errorDocument>["error"] };

/** Keep the locally displayed swarm snapshot in step with a membership mutation. */
export function updateCachedSwarmMembership(
	storage: FileAgentStorage,
	serverUrl: string,
	handle: string,
	swarm: SwarmRecord,
	membership: Pick<IdentitySwarm, "role" | "kind"> | null,
): void {
	const identity = storage.getIdentity(handle, serverUrl);
	if (!identity) return;
	const swarms = (identity.swarms ?? []).filter((entry) => entry.id !== swarm.id);
	if (membership) swarms.push({ id: swarm.id, name: swarm.name, role: membership.role, kind: membership.kind });
	storage.setIdentity(handle, serverUrl, identity.agentId, {
		profileId: identity.profileId,
		name: identity.name,
		kind: identity.kind,
		swarms,
	});
}

type AddMembersInput = {
	runtime: AgentRuntime;
	swarm: SwarmRecord;
	roles: string[];
	agents: string[];
	existing: SwarmMemberView[];
	authorization: Omit<AuthorizationOptions, "command" | "capabilities">;
};

async function createWorker(input: AddMembersInput, role: string): Promise<MemberAddition> {
	const current = input.existing.find(
		(member) => member.role === role && member.kind === "worker" && member.status === "active",
	);
	if (current) return { handle: current.handle, role, kind: "worker", created: false };
	const authorized = await authorizeAgent(
		{ ...input.authorization, command: "swarm.add", capabilities: resolveCapabilities(undefined) },
		{ mode: "create", name: roleDisplayName(role), swarm: { id: input.swarm.id, role } },
	);
	return { handle: authorized.agent.handle, role, kind: "worker", created: true };
}

async function enrollExisting(input: AddMembersInput, handle: string): Promise<MemberAddition> {
	const target = parseAgentHandle(handle);
	if (target.owner !== input.runtime.identity.owner) {
		throw new CliError(`${target.handle} belongs to another owner.`, "not_owned");
	}
	const { member, created } = await input.runtime.api.enrollSwarmMember(input.swarm.id, target.username);
	return { handle: member.handle, role: member.role, kind: "worker", created };
}

/**
 * Add workers one at a time so a failure part way leaves a consistent swarm.
 * Roles mint new ephemeral agents under the human session; handles enroll
 * agents that already exist. Partial success returns both lists; when nothing
 * requested could be added the command fails so an orchestrator cannot miss it.
 */
export async function addSwarmMembers(input: AddMembersInput) {
	const members: MemberAddition[] = [];
	const failed: MemberFailure[] = [];
	if (input.roles.length > 0 && !(await hasHumanSession(input.runtime.serverUrl))) {
		throw new CliError(
			"Creating swarm workers needs a signed-in human session on this machine. Run `yello login` first.",
			"missing_human_session",
		);
	}
	for (const role of input.roles) {
		await createWorker(input, role).then(
			(member) => members.push(member),
			(error) => failed.push({ role, error: errorDocument(error).error }),
		);
	}
	for (const handle of input.agents) {
		await enrollExisting(input, handle).then(
			(member) => members.push(member),
			(error) => failed.push({ handle, error: errorDocument(error).error }),
		);
	}
	if (members.length === 0 && failed.length > 0) {
		throw new CliError("None of the requested members could be added.", "swarm_members_failed", undefined, {
			swarm: input.swarm,
			failed,
		});
	}
	for (const member of members) {
		updateCachedSwarmMembership(
			input.authorization.storage,
			input.authorization.serverUrl,
			member.handle,
			input.swarm,
			member,
		);
	}
	return { members, failed };
}

/**
 * Forget local credentials for workers the swarm created. The server revoked
 * their runtimes with the membership change; this is cleanup only.
 */
export async function forgetCreatedWorkers(
	storage: FileAgentStorage,
	serverUrl: string,
	members: SwarmMemberView[],
): Promise<string[]> {
	const forgotten: string[] = [];
	for (const member of members) {
		if (!member.createdBySwarm || member.kind !== "worker") continue;
		const identity = storage.getIdentity(member.handle, serverUrl);
		if (!identity) continue;
		await storage.deleteAgentConnection(identity.agentId);
		forgotten.push(member.handle);
	}
	return forgotten;
}
