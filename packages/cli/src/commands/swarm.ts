import { define } from "gunshi";
import { createAssignedAgent, preflightAssignedAgent } from "@/commands/agent/create";
import { sharing as agentSharing } from "@/commands/agent/visibility";
import { defineGroup } from "@/commands/group";
import { swarmBoardCommands } from "@/commands/swarm-board";
import { friendlyAgentUsername, requestedAgentUsername } from "@/lib/agent-username";
import type { YelloApi } from "@/lib/api";
import { cliCommand } from "@/lib/current-cli";
import type { AgentSharing } from "@/lib/directory-sharing";
import { bold, dim, green, terminalSafeText } from "@/lib/format";
import { assertOrganizationMember } from "@/lib/human-agent-bootstrap";
import { CliError, errorDocument, prettyArg, printSuccess } from "@/lib/json-output";
import { standaloneActivation } from "@/lib/recovery-command";
import { type AgentRuntime, parseAgentHandle, runtimeMeta, withAgentRuntime } from "@/lib/runtime";

type Visibility = "private" | "organization" | "public";

type SwarmEntry = Awaited<ReturnType<YelloApi["swarms"]>>["data"][number];

type SwarmMember = Awaited<ReturnType<YelloApi["swarm"]>>["members"][number];

type SwarmDetail = Awaited<ReturnType<YelloApi["swarm"]>>;

const swarmArg = {
	swarm: { type: "positional", required: false, description: "Swarm name or ID (optional when only one is active)" },
	pretty: prettyArg,
} as const;

function visibility(value: string | undefined): Visibility {
	if (value === undefined || value === "private" || value === "organization" || value === "public") {
		return value ?? "private";
	}

	throw new CliError("Visibility must be private, organization, or public.", "invalid_arguments");
}

function agents(values: string[] | undefined) {
	return [...new Set((values ?? []).flatMap((value) => value.split(/[\s,]+/)).filter(Boolean))].map(parseAgentHandle);
}

function spawnLabels(values: string[] | undefined): string[] {
	const labels = (values ?? [])
		.flatMap((value) => value.split(/[\s,]+/))
		.filter(Boolean)
		.map(requestedAgentUsername);

	return labels;
}

function validateOwners(runtime: AgentRuntime, handles: ReturnType<typeof agents>): void {
	const owner = parseAgentHandle(runtime.agent.handle).owner;
	const invalid = handles.filter((handle) => handle.owner !== owner);

	if (invalid.length) {
		throw new CliError("All swarm members must belong to the coordinator's owner.", "not_owned", undefined, {
			handles: invalid.map((handle) => handle.handle),
		});
	}
}

function enrollCommand(runtime: AgentRuntime, swarmId: string, handle: string): string {
	return cliCommand(["--as", runtime.agent.handle, "swarm", "add", swarmId, "--agents", handle]);
}

async function allSwarms(api: YelloApi, status: "active" | "all" = "active"): Promise<SwarmEntry[]> {
	const entries: SwarmEntry[] = [];

	for (let page = 1; ; page += 1) {
		const result = await api.swarms(status, page);
		entries.push(...result.data);

		if (!result.pagination.hasMore) return entries;
	}
}

function namedSwarm(entries: SwarmEntry[], name: string, includeEnded: boolean): SwarmEntry {
	const matches = entries.filter(({ swarm }) => swarm.name.toLowerCase() === name);
	const activeMatch = matches.find(({ swarm }) => swarm.status === "active");

	if (activeMatch) return activeMatch;

	if (matches.length > 1) {
		throw new CliError(
			`Several ended swarms are named "${name}"; use an ID: ${matches.map(({ swarm }) => swarm.id).join(", ")}.`,
			"swarm_ambiguous",
		);
	}

	if (matches[0]) return matches[0];
	throw new CliError(`${includeEnded ? "Swarm" : "Active swarm"} "${name}" was not found.`, "swarm_not_found");
}

export async function resolveSwarm(
	runtime: AgentRuntime,
	name?: string,
	includeEnded = false,
): Promise<SwarmEntry | SwarmDetail> {
	const wanted = name?.trim().toLowerCase();

	// IDs are authoritative; visibility belongs to the detail endpoint, not the membership list.
	if (wanted && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(wanted)) {
		return runtime.api.swarm(wanted);
	}

	const entries = await allSwarms(runtime.api, includeEnded && wanted ? "all" : "active");

	if (wanted) return namedSwarm(entries, wanted, includeEnded);

	if (entries.length === 1 && entries[0]) return entries[0];

	if (entries.length > 1) {
		throw new CliError(
			`This agent belongs to several swarms; name one: ${entries.map(({ swarm }) => swarm.name).join(", ")}.`,
			"swarm_ambiguous",
		);
	}

	throw new CliError("This agent has no active swarms.", "swarm_not_found");
}

async function allMembers(api: YelloApi, swarmId: string, firstPage?: SwarmDetail): Promise<SwarmMember[]> {
	const members: SwarmMember[] = [];

	for (let page = 1; ; page += 1) {
		const result = page === 1 && firstPage ? firstPage : await api.swarm(swarmId, page);
		members.push(...result.members);

		if (!result.pagination.hasMore) return members;
	}
}

async function addMembers(runtime: AgentRuntime, swarmId: string, handles: ReturnType<typeof agents>) {
	const members: Array<{ handle: string; created: boolean }> = [];

	const failed: Array<{
		handle: string;
		stage: "enroll";
		error: ReturnType<typeof errorDocument>["error"];
		recoveryCommand: string;
	}> = [];

	for (const handle of handles) {
		try {
			const result = await runtime.api.enrollSwarmMember(swarmId, handle.username);
			members.push({ handle: result.member.handle, created: result.created });
		} catch (error) {
			failed.push({
				handle: handle.handle,
				stage: "enroll",
				error: errorDocument(error).error,
				recoveryCommand: enrollCommand(runtime, swarmId, handle.handle),
			});
		}
	}

	return { members, failed };
}

async function spawnMembers(
	runtime: AgentRuntime,
	swarmId: string,
	swarmName: string,
	labels: string[],
	spawnSharing: AgentSharing | undefined,
) {
	const assignments: Array<{
		requestedUsername: string;
		agent: Awaited<ReturnType<typeof createAssignedAgent>>["agent"];
		session: Awaited<ReturnType<typeof createAssignedAgent>>["session"];
		enrolled: boolean;
		recoveryCommand?: string;
	}> = [];

	const failed: Array<{
		requestedUsername: string;
		stage: "create" | "enroll";
		handle?: string;
		error: ReturnType<typeof errorDocument>["error"];
		recoveryCommand?: string;
	}> = [];

	for (const label of labels) {
		const username = friendlyAgentUsername([runtime.agent.username, swarmName, label]);

		try {
			runtime.assertCurrent();

			const assignment = await createAssignedAgent({
				name: label,
				username,
				sharing: spawnSharing,
				command: "swarm.create",
				emit: false,
			});

			const saved: (typeof assignments)[number] = {
				requestedUsername: label,
				agent: assignment.agent,
				session: assignment.session,
				enrolled: false,
			};

			// Keep every created identity even when its subsequent enrollment fails.
			assignments.push(saved);

			try {
				await runtime.api.enrollSwarmMember(swarmId, assignment.agent.username);
				saved.enrolled = true;
			} catch (error) {
				saved.recoveryCommand = enrollCommand(runtime, swarmId, assignment.agent.handle);
				failed.push({
					requestedUsername: label,
					stage: "enroll",
					handle: assignment.agent.handle,
					error: errorDocument(error).error,
					recoveryCommand: saved.recoveryCommand,
				});
			}
		} catch (error) {
			failed.push({ requestedUsername: label, stage: "create", error: errorDocument(error).error });
		}
	}

	return { assignments, failed };
}

async function preflightCreation(
	runtime: AgentRuntime,
	values: {
		name: string;
		visibility?: string;
		agents?: string[];
		spawn?: string[];
		"spawn-visibility"?: string;
		"spawn-organization"?: string;
	},
) {
	const name = requestedAgentUsername(values.name.trim().toLowerCase());
	const sharing = visibility(values.visibility);
	const handles = agents(values.agents);
	const labels = spawnLabels(values.spawn);

	if (values.agents?.length && handles.length === 0)
		throw new CliError("Provide at least one agent handle.", "invalid_arguments");

	if (values.spawn?.length && labels.length === 0)
		throw new CliError("Provide at least one child label.", "invalid_arguments");

	if (values["spawn-organization"] && !values["spawn-visibility"])
		throw new CliError("Provide --spawn-visibility with --spawn-organization.", "invalid_arguments");

	if (values["spawn-visibility"] !== undefined && labels.length === 0)
		throw new CliError("Provide --spawn with --spawn-visibility.", "invalid_arguments");

	const spawnSharing =
		values["spawn-visibility"] === undefined
			? undefined
			: agentSharing(values["spawn-visibility"], values["spawn-organization"], "--spawn-organization");

	validateOwners(runtime, handles);

	if (sharing === "organization" && !runtime.agent.organizationId) {
		throw new CliError("Select an organization before sharing a swarm with it.", "organization_required");
	}

	for (const handle of handles) await runtime.api.profile(handle.handle);

	if (labels.length) await preflightAssignedAgent(runtime);

	// Check before the swarm exists; each worker checks again before it registers.
	if (spawnSharing?.organizationId) await assertOrganizationMember(runtime.serverUrl, spawnSharing.organizationId);

	return { name, sharing, handles, labels, spawnSharing };
}

const createCommand = define({
	name: "create",
	description: "Create a swarm and optionally enroll or spawn agents",
	args: {
		name: { type: "positional", required: true, description: "Swarm name" },
		agents: { type: "string", multiple: true, description: "Agent handles to enroll" },
		spawn: {
			type: "string",
			multiple: true,
			description: "Child username label to create and enroll (repeat for parallel agents)",
		},
		visibility: { type: "string", description: "private, organization, or public" },
		"spawn-visibility": {
			type: "string",
			description: "Spawned agents' visibility: private, organization, or public; the server default when omitted",
		},
		"spawn-organization": {
			type: "string",
			description: "Organization ID for spawned agents; required for organization visibility",
		},
		pretty: prettyArg,
	},
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const { name, sharing, handles, labels, spawnSharing } = await preflightCreation(runtime, values);

			const created = await runtime.api.createSwarm({
				name,
				visibility: sharing,
			});

			const added = await addMembers(runtime, created.swarm.id, handles);
			const spawned = await spawnMembers(runtime, created.swarm.id, created.swarm.name, labels, spawnSharing);

			const data = {
				...created,
				members: added.members,
				assignments: spawned.assignments,
				failed: [...added.failed, ...spawned.failed],
			};

			if (data.failed.length) {
				const failures = data.failed.map(
					(failure) =>
						`${"handle" in failure && failure.handle ? failure.handle : "requestedUsername" in failure ? failure.requestedUsername : "Agent"} (${failure.stage}): ${failure.error.message}`,
				);

				const commands = [
					...added.failed.map((failure) => failure.recoveryCommand),
					...spawned.failed.flatMap((failure) => (failure.recoveryCommand ? [failure.recoveryCommand] : [])),
				];

				const assignments = spawned.assignments.map(
					(assignment) =>
						`${assignment.agent.handle}: ${standaloneActivation(assignment.session.requiredEnvironment.YELLO_AGENT_SESSION)}`,
				);

				throw new CliError(
					`Swarm ${created.swarm.name} (${created.swarm.id}) was created, but setup is incomplete.\n${[...failures, ...assignments, ...commands].join("\n")}`,
					"swarm_setup_incomplete",
					undefined,
					data,
				);
			}

			if (!values.pretty) return printSuccess("swarm.create", data, runtimeMeta(runtime));
			console.log(`${green("✓")} Swarm ${bold(created.swarm.name)} created.`);

			for (const member of added.members)
				console.log(`  ${member.handle}${member.created ? "" : dim(" (existing)")}`);

			for (const assignment of spawned.assignments) {
				console.log(`  ${assignment.agent.handle}`);
				console.log(dim(`    ${standaloneActivation(assignment.session.requiredEnvironment.YELLO_AGENT_SESSION)}`));
			}
		}),
});

const listCommand = define({
	name: "list",
	description: "List swarms this agent belongs to",
	args: { all: { type: "boolean", description: "Include ended swarms", default: false }, pretty: prettyArg },
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const swarms = await allSwarms(runtime.api, values.all ? "all" : "active");

			if (!values.pretty) return printSuccess("swarm.list", { swarms }, runtimeMeta(runtime));

			if (swarms.length === 0) return console.log(dim("No swarms."));

			for (const { swarm } of swarms)
				console.log(`${bold(swarm.name)} ${dim(`${swarm.status} · ${swarm.visibility}`)}`);
		}),
});

const showCommand = define({
	name: "show",
	description: "Show a swarm and its members",
	args: swarmArg,
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const entry = await resolveSwarm(runtime, values.swarm, true);
			const detail = "members" in entry ? entry : await runtime.api.swarm(entry.swarm.id);
			const members = await allMembers(runtime.api, entry.swarm.id, detail);
			const data = { ...detail, members };

			if (!values.pretty) return printSuccess("swarm.show", data, runtimeMeta(runtime));
			console.log(`${bold(detail.swarm.name)} ${dim(`${detail.swarm.status} · ${members.length} members`)}`);

			for (const member of members) console.log(`  ${member.handle} ${dim(member.status)}`);
		}),
});

const peersCommand = define({
	name: "peers",
	description: "List the other active members of a swarm",
	args: swarmArg,
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const entry = await resolveSwarm(runtime, values.swarm);

			const peers = (await allMembers(runtime.api, entry.swarm.id)).filter(
				(member) => member.status === "active" && member.agentProfileId !== runtime.agent.id,
			);

			if (!values.pretty) return printSuccess("swarm.peers", { swarm: entry.swarm, peers }, runtimeMeta(runtime));

			if (peers.length === 0) return console.log(dim(`No other members in ${entry.swarm.name}.`));

			for (const peer of peers) {
				const description = terminalSafeText(
					(peer.description ?? "").replace(/\r\n?|\u2028|\u2029/g, "\n"),
				).replaceAll("\n", " ");

				console.log(`${bold(peer.handle)}${description ? dim(` · ${description}`) : ""}`);
			}
		}),
});

const addCommand = define({
	name: "add",
	description: "Enroll existing agents in a swarm",
	args: {
		...swarmArg,
		agents: { type: "string", multiple: true, required: true, description: "Agent handles to enroll" },
	},
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const handles = agents(values.agents);

			if (!handles.length) throw new CliError("Provide at least one agent handle.", "invalid_arguments");
			validateOwners(runtime, handles);
			const entry = await resolveSwarm(runtime, values.swarm);
			const result = await addMembers(runtime, entry.swarm.id, handles);

			if (result.failed.length > 0) {
				throw new CliError(
					`Some requested agents could not be added to ${entry.swarm.name}. Retry:\n${result.failed.map((failure) => failure.recoveryCommand).join("\n")}`,
					"swarm_members_failed",
					undefined,
					{ swarm: entry.swarm, ...result },
				);
			}

			if (!values.pretty) return printSuccess("swarm.add", { swarm: entry.swarm, ...result }, runtimeMeta(runtime));
			console.log(`${green("✓")} ${bold(entry.swarm.name)} updated.`);
		}),
});

const updateCommand = define({
	name: "update",
	description: "Update a swarm's visibility",
	args: {
		...swarmArg,
		visibility: { type: "string", required: true, description: "private, organization, or public" },
	},
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const entry = await resolveSwarm(runtime, values.swarm);
			const swarm = await runtime.api.updateSwarm(entry.swarm.id, visibility(values.visibility));

			if (!values.pretty) return printSuccess("swarm.update", { swarm }, runtimeMeta(runtime));
			console.log(`${green("✓")} Swarm ${bold(swarm.name)} is now ${swarm.visibility}.`);
		}),
});

const removeCommand = define({
	name: "remove",
	description: "Remove an agent from a swarm",
	args: {
		...swarmArg,
		member: { type: "string", required: true, description: "Handle of the member to remove" },
	},
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const entry = await resolveSwarm(runtime, values.swarm);
			const handle = parseAgentHandle(values.member).handle;

			const member = (await allMembers(runtime.api, entry.swarm.id)).find(
				(candidate) => candidate.handle === handle && candidate.status === "active",
			);

			if (!member) throw new CliError(`${handle} is not an active member.`, "member_not_found");
			const result = await runtime.api.removeSwarmMember(entry.swarm.id, member.agentProfileId);

			if (!values.pretty)
				return printSuccess("swarm.remove", { swarm: entry.swarm, handle, ...result }, runtimeMeta(runtime));
			console.log(`${green("✓")} Removed ${bold(handle)} from ${entry.swarm.name}.`);
		}),
});

const leaveCommand = define({
	name: "leave",
	description: "Leave a swarm as the selected agent",
	args: swarmArg,
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const entry = await resolveSwarm(runtime, values.swarm);
			const result = await runtime.api.removeSwarmMember(entry.swarm.id, runtime.agent.id, true);

			if (!values.pretty)
				return printSuccess("swarm.leave", { swarm: entry.swarm, ...result }, runtimeMeta(runtime));
			console.log(`${green("✓")} Left ${bold(entry.swarm.name)}.`);
		}),
});

const endCommand = define({
	name: "end",
	description: "End a swarm and remove every active member",
	args: swarmArg,
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const entry = await resolveSwarm(runtime, values.swarm);
			const result = await runtime.api.endSwarm(entry.swarm.id);

			if (!values.pretty) return printSuccess("swarm.end", result, runtimeMeta(runtime));
			console.log(`${green("✓")} Swarm ${bold(result.swarm.name)} ended.`);
		}),
});

export default defineGroup({
	name: "swarm",
	description: "Create and coordinate groups of agents",
	commands: [
		...swarmBoardCommands,
		createCommand,
		listCommand,
		showCommand,
		peersCommand,
		addCommand,
		updateCommand,
		removeCommand,
		leaveCommand,
		endCommand,
	],
});
