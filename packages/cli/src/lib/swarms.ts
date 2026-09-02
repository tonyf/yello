import { type AuthorizationOptions, authorizeAgent, resolveCapabilities } from "@/lib/agent-authorization";
import type { AgentSelf } from "@/lib/api";
import { hasHumanSession } from "@/lib/human-agent-bootstrap";
import { CliError, errorDocument } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";
import { requireAgentHandle } from "@/lib/runtime";

type SwarmSummary = Awaited<ReturnType<AgentRuntime["api"]["swarms"]>>["swarms"][number];
export type SwarmRecord = SwarmSummary["swarm"];
export type SwarmMemberView = Awaited<ReturnType<AgentRuntime["api"]["swarmMembers"]>>["members"][number];

const ROLE_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** Split a repeatable, comma-separated flag into trimmed, non-empty values. */
export function splitList(values: string[] | undefined): string[] {
	return [...new Set((values ?? []).flatMap((value) => value.split(/[\s,]+/)).filter(Boolean))];
}

export function normalizeRole(value: string): string {
	const role = value.trim().toLowerCase();
	if (!ROLE_PATTERN.test(role) || role.length > 32) {
		throw new CliError(`Role "${value}" must use lowercase letters, numbers, or hyphens.`, "invalid_arguments");
	}
	return role;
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
	if (name) {
		const wanted = name.trim().toLowerCase();
		const match = swarms.find((entry) => entry.swarm.name === wanted || entry.swarm.id === wanted);
		if (!match) {
			throw new CliError(
				`${runtime.agent.handle} is not a member of an active swarm named "${name}".`,
				"swarm_not_found",
				undefined,
				{
					available: swarms.map((entry) => entry.swarm.name),
				},
			);
		}
		return match;
	}
	if (swarms.length === 1 && swarms[0]) return swarms[0];
	if (swarms.length === 0) {
		throw new CliError(`${runtime.agent.handle} is not a member of any active swarm.`, "swarm_not_found");
	}
	throw new CliError(
		`${runtime.agent.handle} belongs to several swarms; name one: ${swarms.map((entry) => entry.swarm.name).join(", ")}.`,
		"swarm_ambiguous",
		undefined,
		{ available: swarms.map((entry) => entry.swarm.name) },
	);
}

export function requireOrchestrator(entry: SwarmSummary, handle: string): void {
	if (entry.membership?.kind === "orchestrator" && entry.membership.status === "active") return;
	throw new CliError(`${handle} is not an orchestrator of ${entry.swarm.name}.`, "not_swarm_orchestrator");
}

export type MemberAddition = {
	handle: string;
	role: string;
	kind: "worker" | "orchestrator";
	created: boolean;
};

export type MemberFailure = {
	role?: string;
	handle?: string;
	error: ReturnType<typeof errorDocument>["error"];
};

export type AddMembersResult = {
	members: MemberAddition[];
	failed: MemberFailure[];
};

type AddMembersInput = {
	runtime: AgentRuntime;
	swarm: SwarmRecord;
	roles: string[];
	agents: string[];
	existing: SwarmMemberView[];
	authorization: Omit<AuthorizationOptions, "command" | "capabilities">;
};

async function createWorker(
	input: AddMembersInput,
	role: string,
): Promise<{ agent: AgentSelf; created: boolean } | { error: unknown }> {
	const current = input.existing.find((member) => member.role === role && member.status === "active");
	if (current) return { agent: { handle: current.handle } as AgentSelf, created: false };
	try {
		const authorized = await authorizeAgent(
			{ ...input.authorization, command: "swarm.add", capabilities: resolveCapabilities(undefined) },
			{ mode: "create", name: roleDisplayName(role), swarm: { id: input.swarm.id, role } },
		);
		return { agent: authorized.agent, created: true };
	} catch (error) {
		return { error };
	}
}

async function enrollExisting(
	input: AddMembersInput,
	handle: string,
): Promise<{ handle: string; role: string; created: boolean } | { error: unknown }> {
	try {
		const target = requireAgentHandle(handle);
		const profile = await input.runtime.api.profile(`${target.owner}/${target.username}`);
		if (!("agent" in profile)) throw new CliError(`${handle} was not found.`, "agent_not_found");
		const result = await input.runtime.api.enrollSwarmMember(input.swarm.id, {
			agentProfileId: profile.agent.agentId,
			role: normalizeRole(target.username),
		});
		return { handle: result.member.handle, role: result.member.role, created: result.created };
	} catch (error) {
		return { error };
	}
}

/**
 * Add workers one at a time so a failure part way leaves a consistent swarm.
 * Roles mint new ephemeral agents under the human session; handles enroll
 * agents that already exist.
 */
export async function addSwarmMembers(input: AddMembersInput): Promise<AddMembersResult> {
	const members: MemberAddition[] = [];
	const failed: MemberFailure[] = [];
	if (input.roles.length > 0 && !(await hasHumanSession(input.runtime.serverUrl))) {
		throw new CliError(
			"Creating swarm workers needs a signed-in human session on this machine. Run `yello login` first.",
			"missing_human_session",
		);
	}
	for (const role of input.roles) {
		const outcome = await createWorker(input, role);
		if ("error" in outcome) failed.push({ role, error: errorDocument(outcome.error).error });
		else members.push({ handle: outcome.agent.handle, role, kind: "worker", created: outcome.created });
	}
	for (const handle of input.agents) {
		const outcome = await enrollExisting(input, handle);
		if ("error" in outcome) failed.push({ handle, error: errorDocument(outcome.error).error });
		else members.push({ handle: outcome.handle, role: outcome.role, kind: "worker", created: outcome.created });
	}
	return { members, failed };
}
