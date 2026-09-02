import { define } from "gunshi";
import { FileAgentStorage } from "@/lib/agent-storage";
import { bold, green } from "@/lib/format";
import { CliError, prettyArg, printSuccess } from "@/lib/json-output";
import { requireAgentHandle, runtimeMeta, withAgentRuntime } from "@/lib/runtime";
import { requireOrchestrator, resolveSwarm } from "@/lib/swarms";

const removeCommand = define({
	name: "remove",
	description: "Remove a member from a swarm, revoking a worker the swarm created",
	examples: `$ yello --as <owner/agent> swarm remove checkout-fix --member tony/parser-x9q2`,
	args: {
		swarm: { type: "positional", required: false, description: "Swarm name (optional when this agent is in one)" },
		member: { type: "string", description: "Handle of the member to remove" },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => {
		if (!flags.member) throw new CliError("Provide --member <owner/agent>.", "invalid_arguments");
		const target = requireAgentHandle(flags.member);
		const handle = `${target.owner}/${target.username}`;
		return withAgentRuntime(async (runtime) => {
			const entry = await resolveSwarm(runtime, flags.swarm);
			requireOrchestrator(entry, runtime.agent.handle);
			const { members } = await runtime.api.swarmMembers(entry.swarm.id);
			const member = members.find((candidate) => candidate.handle === handle && candidate.status === "active");
			if (!member)
				throw new CliError(`${handle} is not an active member of ${entry.swarm.name}.`, "member_not_found");
			const result = await runtime.api.removeSwarmMember(entry.swarm.id, member.agentProfileId, false);
			const storage = new FileAgentStorage();
			if (result.runtimeRevoked && storage.getIdentity(handle, runtime.serverUrl)) {
				await storage.deleteAgentConnection(storage.getIdentity(handle, runtime.serverUrl)?.agentId ?? "");
			}
			const data = { swarm: entry.swarm, handle, ...result };
			if (!flags.pretty) return printSuccess("swarm.remove", data, runtimeMeta(runtime));
			console.log(`${green("✓")} Removed ${bold(handle)} from ${entry.swarm.name}.`);
		});
	},
});

export default removeCommand;
