import { define } from "gunshi";
import { FileAgentStorage } from "@/lib/agent-storage";
import { bold, dim, green } from "@/lib/format";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { runtimeMeta, withAgentRuntime } from "@/lib/runtime";
import { requireOrchestrator, resolveSwarm } from "@/lib/swarms";

const endCommand = define({
	name: "end",
	description: "End a swarm: remove every member and revoke the workers it created",
	examples: `$ yello --as <owner/agent> swarm end checkout-fix`,
	args: {
		swarm: { type: "positional", required: false, description: "Swarm name (optional when this agent is in one)" },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) =>
		withAgentRuntime(async (runtime) => {
			const entry = await resolveSwarm(runtime, flags.swarm);
			requireOrchestrator(entry, runtime.agent.handle);
			const { members } = await runtime.api.swarmMembers(entry.swarm.id);
			const result = await runtime.api.endSwarm(entry.swarm.id);

			// Workers the swarm created are revoked server-side; forget their local credentials too.
			const storage = new FileAgentStorage();
			const forgotten: string[] = [];
			for (const member of members) {
				if (!member.createdBySwarm || member.kind !== "worker") continue;
				const identity = storage.getIdentity(member.handle, runtime.serverUrl);
				if (!identity) continue;
				await storage.deleteAgentConnection(identity.agentId);
				forgotten.push(member.handle);
			}

			const data = { ...result, forgottenIdentities: forgotten };
			if (!flags.pretty) return printSuccess("swarm.end", data, runtimeMeta(runtime));
			console.log(`${green("✓")} Swarm ${bold(result.swarm.name)} ended.`);
			console.log(dim(`${result.removedMembers} members removed, ${result.revokedRuntimes} runtimes revoked.`));
		}),
});

export default endCommand;
