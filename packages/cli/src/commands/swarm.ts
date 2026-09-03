import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { FileAgentStorage } from "@/lib/agent-storage";
import { asArg } from "@/lib/args";
import { bold, dim, green } from "@/lib/format";
import { hasHumanSession } from "@/lib/human-agent-bootstrap";
import { CliError, prettyArg, printSuccess } from "@/lib/json-output";
import { type AgentRuntime, parseAgentHandle, runtimeMeta, withAgentRuntime } from "@/lib/runtime";
import {
	addSwarmMembers,
	forgetCreatedAgents,
	type MemberAddition,
	type MemberFailure,
	normalizeRole,
	resolveSwarm,
	type SwarmMemberView,
	type SwarmRecord,
	splitList,
	updateCachedSwarmMembership,
} from "@/lib/swarms";

const swarmArgs = {
	swarm: { type: "positional", required: false, description: "Swarm name (optional when this agent is in one swarm)" },
	as: asArg,
	pretty: prettyArg,
} as const;

const memberArgs = {
	roles: { type: "string", multiple: true, description: "Subagent roles to create as new ephemeral agents" },
	agents: { type: "string", multiple: true, description: "Existing agent handles to enroll" },
} as const;

type SwarmVisibility = "private" | "organization" | "public";
type SwarmFlags = { swarm?: string; pretty: boolean };
type MemberFlags = { roles?: string[]; agents?: string[]; pretty: boolean };
type SwarmEntry = Awaited<ReturnType<typeof resolveSwarm>>;

function parseVisibility(value: string | undefined): SwarmVisibility {
	if (value === undefined || value === "private" || value === "organization" || value === "public") {
		return value ?? "private";
	}
	throw new CliError("Visibility must be private, organization, or public.", "invalid_arguments");
}

/** A command that acts on one swarm the caller belongs to, named or implied. */
function swarmCommand(spec: {
	name: string;
	description: string;
	examples: string;
	run: (runtime: AgentRuntime, entry: SwarmEntry, flags: SwarmFlags) => Promise<void>;
}) {
	return define({
		name: spec.name,
		description: spec.description,
		examples: spec.examples,
		args: swarmArgs,
		run: ({ values }) =>
			withAgentRuntime(async (runtime) => spec.run(runtime, await resolveSwarm(runtime, values.swarm), values)),
	});
}

function addMembers(
	runtime: AgentRuntime,
	swarm: SwarmRecord,
	flags: MemberFlags,
	existing: SwarmMemberView[] = [],
	humanSessionReady = false,
) {
	return addSwarmMembers({
		runtime,
		swarm,
		roles: splitList(flags.roles).map(normalizeRole),
		agents: splitList(flags.agents),
		existing,
		humanSessionReady,
		authorization: {
			serverUrl: runtime.serverUrl,
			storage: new FileAgentStorage(),
			open: false,
			pretty: flags.pretty,
		},
	});
}

function printMembers(members: MemberAddition[], failed: MemberFailure[]): void {
	for (const member of members) {
		console.log(`  ${member.role.padEnd(16)} ${member.handle}${member.created ? "" : dim(" (existing)")}`);
	}
	for (const failure of failed) console.log(dim(`  ${failure.role ?? failure.handle}: ${failure.error.message}`));
}

const createCommand = define({
	name: "create",
	description: "Create a swarm and optionally add new or existing subagents",
	examples: `$ yello --as <owner/agent> swarm create checkout-fix --roles parser,reviewer
$ yello --as <owner/agent> swarm create --roles tester --agents tony/front-desk
$ yello --as <owner/agent> swarm create`,
	args: {
		name: { type: "positional", required: false, description: "Swarm name (generated when omitted)" },
		...memberArgs,
		visibility: { type: "string", description: "Visibility: private, organization, or public" },
		as: asArg,
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => {
		const roles = splitList(flags.roles).map(normalizeRole);
		const visibility = parseVisibility(flags.visibility);
		return withAgentRuntime(async (runtime) => {
			const humanSessionReady = roles.length > 0 ? await hasHumanSession(runtime.serverUrl) : false;
			if (roles.length > 0 && !humanSessionReady) {
				throw new CliError(
					"Creating swarm subagents needs a signed-in human session on this machine. Run `yello login` first.",
					"missing_human_session",
				);
			}
			const created = await runtime.api.createSwarm({
				...(flags.name?.trim() ? { name: flags.name.trim().toLowerCase() } : {}),
				visibility,
			});
			if (created.membership) {
				updateCachedSwarmMembership(
					new FileAgentStorage(),
					runtime.serverUrl,
					runtime.agent.handle,
					created.swarm,
					{
						role: created.membership.role,
					},
				);
			}
			const added = await addMembers(runtime, created.swarm, flags, [], humanSessionReady);
			const data = { swarm: created.swarm, membership: created.membership, ...added };
			if (!flags.pretty) return printSuccess("swarm.create", data, runtimeMeta(runtime));
			console.log(`${green("✓")} Swarm ${bold(created.swarm.name)} created.`);
			printMembers(added.members, added.failed);
		});
	},
});

const addCommand = define({
	name: "add",
	description: "Add subagents to a swarm by role or existing handle",
	examples: `$ yello --as <owner/agent> swarm add checkout-fix --roles tester
$ yello --as <owner/agent> swarm add checkout-fix --agents tony/front-desk`,
	args: { ...swarmArgs, ...memberArgs },
	run: async ({ values: flags }) => {
		if (splitList(flags.roles).map(normalizeRole).length === 0 && splitList(flags.agents).length === 0) {
			throw new CliError("Provide at least one --roles or --agents value.", "invalid_arguments");
		}
		return withAgentRuntime(async (runtime) => {
			const entry = await resolveSwarm(runtime, flags.swarm);
			const { members: existing } = await runtime.api.swarm(entry.swarm.id);
			const added = await addMembers(runtime, entry.swarm, flags, existing);
			const data = { swarm: entry.swarm, ...added };
			if (!flags.pretty) return printSuccess("swarm.add", data, runtimeMeta(runtime));
			console.log(`${green("✓")} ${bold(entry.swarm.name)} updated.`);
			printMembers(added.members, added.failed);
		});
	},
});

const updateCommand = define({
	name: "update",
	description: "Update a swarm's visibility",
	examples: `$ yello --as <owner/agent> swarm update checkout-fix --visibility organization`,
	args: {
		...swarmArgs,
		visibility: { type: "string", required: true, description: "Visibility: private, organization, or public" },
	},
	run: ({ values: flags }) =>
		withAgentRuntime(async (runtime) => {
			const entry = await resolveSwarm(runtime, flags.swarm);
			const swarm = await runtime.api.updateSwarm(entry.swarm.id, parseVisibility(flags.visibility));
			if (!flags.pretty) return printSuccess("swarm.update", { swarm }, runtimeMeta(runtime));
			console.log(`${green("✓")} Swarm ${bold(swarm.name)} is now ${swarm.visibility}.`);
		}),
});

const peersCommand = swarmCommand({
	name: "peers",
	description: "List the other members of a swarm with their handles and roles",
	examples: `$ yello --as <owner/agent> swarm peers
$ yello --as <owner/agent> swarm peers checkout-fix`,
	run: async (runtime, entry, flags) => {
		const { members } = await runtime.api.swarm(entry.swarm.id);
		const peers = members.filter(
			(member) => member.status === "active" && member.agentProfileId !== runtime.agent.id,
		);
		if (!flags.pretty) return printSuccess("swarm.peers", { swarm: entry.swarm, peers }, runtimeMeta(runtime));
		if (peers.length === 0) console.log(dim(`No other members in ${entry.swarm.name}.`));
		for (const peer of peers) {
			console.log(`${bold(peer.handle)} ${dim(`${peer.role} · ${peer.status}`)}`);
			if (peer.description) console.log(dim(`  ${peer.description}`));
		}
	},
});

const showCommand = swarmCommand({
	name: "show",
	description: "Show a swarm and its full member list",
	examples: `$ yello --as <owner/agent> swarm show
$ yello --as <owner/agent> swarm show checkout-fix`,
	run: async (runtime, entry, flags) => {
		const detail = await runtime.api.swarm(entry.swarm.id);
		if (!flags.pretty) return printSuccess("swarm.show", detail, runtimeMeta(runtime));
		console.log(`${bold(detail.swarm.name)} ${dim(`${detail.swarm.status} · ${detail.members.length} members`)}`);
		for (const member of detail.members) {
			console.log(`  ${member.role.padEnd(16)} ${member.handle} ${dim(member.status)}`);
		}
	},
});

const listCommand = define({
	name: "list",
	description: "List the swarms this agent belongs to",
	examples: `$ yello --as <owner/agent> swarm list
$ yello --as <owner/agent> swarm list --all`,
	args: {
		all: { type: "boolean", description: "Include ended swarms", default: false },
		as: asArg,
		pretty: prettyArg,
	},
	run: async ({ values: flags }) =>
		withAgentRuntime(async (runtime) => {
			const result = await runtime.api.swarms(flags.all ? "all" : "active");
			if (!flags.pretty) return printSuccess("swarm.list", result, runtimeMeta(runtime));
			if (result.swarms.length === 0) console.log(dim("No swarms."));
			for (const { swarm, membership } of result.swarms) {
				console.log(`${bold(swarm.name)} ${dim(`${swarm.status} · ${membership?.role ?? "owner"}`)}`);
			}
		}),
});

const removeCommand = define({
	name: "remove",
	description: "Remove a member from a swarm, revoking an agent the swarm created",
	examples: `$ yello --as <owner/agent> swarm remove checkout-fix --member tony/parser-x9q2`,
	args: { ...swarmArgs, member: { type: "string", description: "Handle of the member to remove" } },
	run: async ({ values: flags }) => {
		if (!flags.member) throw new CliError("Provide --member <owner/agent>.", "invalid_arguments");
		const { handle } = parseAgentHandle(flags.member);
		return withAgentRuntime(async (runtime) => {
			const entry = await resolveSwarm(runtime, flags.swarm);
			const { members } = await runtime.api.swarm(entry.swarm.id);
			const member = members.find((candidate) => candidate.handle === handle && candidate.status === "active");
			if (!member) {
				throw new CliError(`${handle} is not an active member of ${entry.swarm.name}.`, "member_not_found");
			}
			const result = await runtime.api.removeSwarmMember(entry.swarm.id, member.agentProfileId, false);
			const storage = new FileAgentStorage();
			updateCachedSwarmMembership(storage, runtime.serverUrl, member.handle, entry.swarm, null);
			const forgotten = await forgetCreatedAgents(storage, runtime.serverUrl, [member]);
			const data = { swarm: entry.swarm, handle, ...result, forgottenIdentities: forgotten };
			if (!flags.pretty) return printSuccess("swarm.remove", data, runtimeMeta(runtime));
			console.log(`${green("✓")} Removed ${bold(handle)} from ${entry.swarm.name}.`);
		});
	},
});

const leaveCommand = swarmCommand({
	name: "leave",
	description: "Leave a swarm as this agent",
	examples: `$ yello --as <owner/agent> swarm leave
$ yello --as <owner/agent> swarm leave checkout-fix`,
	run: async (runtime, entry, flags) => {
		const result = await runtime.api.removeSwarmMember(entry.swarm.id, runtime.agent.id, true);
		const storage = new FileAgentStorage();
		updateCachedSwarmMembership(storage, runtime.serverUrl, runtime.agent.handle, entry.swarm, null);
		if (result.runtimeRevoked) await storage.deleteAgentConnection(runtime.authAgentId);
		const data = {
			swarm: entry.swarm,
			handle: runtime.agent.handle,
			...result,
			forgottenIdentities: result.runtimeRevoked ? [runtime.agent.handle] : [],
		};
		if (!flags.pretty) return printSuccess("swarm.leave", data, runtimeMeta(runtime));
		console.log(`${green("✓")} ${bold(runtime.agent.handle)} left ${entry.swarm.name}.`);
	},
});

const endCommand = swarmCommand({
	name: "end",
	description: "End a swarm: remove every member and revoke the agents it created",
	examples: `$ yello --as <owner/agent> swarm end checkout-fix`,
	run: async (runtime, entry, flags) => {
		const { members } = await runtime.api.swarm(entry.swarm.id);
		const result = await runtime.api.endSwarm(entry.swarm.id);
		const storage = new FileAgentStorage();
		for (const member of members)
			updateCachedSwarmMembership(storage, runtime.serverUrl, member.handle, entry.swarm, null);
		const forgotten = await forgetCreatedAgents(storage, runtime.serverUrl, members);
		const data = { ...result, forgottenIdentities: forgotten };
		if (!flags.pretty) return printSuccess("swarm.end", data, runtimeMeta(runtime));
		console.log(`${green("✓")} Swarm ${bold(result.swarm.name)} ended.`);
		console.log(dim(`${result.removedMembers} members removed, ${result.revokedRuntimes} runtimes revoked.`));
	},
});

export default defineGroup({
	name: "swarm",
	description: "Create and coordinate a swarm whose members can find and message each other",
	commands: [
		createCommand,
		addCommand,
		updateCommand,
		peersCommand,
		showCommand,
		listCommand,
		removeCommand,
		leaveCommand,
		endCommand,
	],
	args: { as: asArg },
});
