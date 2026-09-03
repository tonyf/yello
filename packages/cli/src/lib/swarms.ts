import type { FileAgentStorage } from "@/lib/agent-storage";
import { CliError, errorDocument } from "@/lib/json-output";
import { type AgentRuntime, parseAgentHandle } from "@/lib/runtime";

type SwarmSummary = Awaited<ReturnType<AgentRuntime["api"]["swarms"]>>["swarms"][number];
export type SwarmRecord = SwarmSummary["swarm"];

/** Split a repeatable, comma-separated flag into trimmed, distinct values. */
export function splitList(values: string[] | undefined): string[] {
	return [...new Set((values ?? []).flatMap((value) => value.split(/[\s,]+/)).filter(Boolean))];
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

export type MemberAddition = { handle: string; created: boolean };
export type MemberFailure = { handle: string; error: ReturnType<typeof errorDocument>["error"] };

/** Keep the locally displayed swarm snapshot in step with a membership mutation. */
export function updateCachedSwarmMembership(
	storage: FileAgentStorage,
	serverUrl: string,
	handle: string,
	swarm: SwarmRecord,
	enrolled: boolean,
): void {
	const identity = storage.getIdentity(handle, serverUrl);
	if (!identity) return;
	const swarms = (identity.swarms ?? []).filter((entry) => entry.id !== swarm.id);
	if (enrolled) swarms.push({ id: swarm.id, name: swarm.name });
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
	agents: string[];
	storage: FileAgentStorage;
};

async function enrollExisting(input: AddMembersInput, handle: string): Promise<MemberAddition> {
	const target = parseAgentHandle(handle);
	if (target.owner !== input.runtime.identity.owner) {
		throw new CliError(`${target.handle} belongs to another owner.`, "not_owned");
	}
	const { member, created } = await input.runtime.api.enrollSwarmMember(input.swarm.id, target.username);
	return { handle: member.handle, created };
}

/** Add agents one at a time and report every success and failure to the command. */
export async function addSwarmMembers(input: AddMembersInput) {
	const members: MemberAddition[] = [];
	const failed: MemberFailure[] = [];
	for (const handle of input.agents) {
		await enrollExisting(input, handle).then(
			(member) => members.push(member),
			(error) => failed.push({ handle, error: errorDocument(error).error }),
		);
	}
	for (const member of members) {
		updateCachedSwarmMembership(input.storage, input.runtime.serverUrl, member.handle, input.swarm, true);
	}
	return { members, failed };
}
