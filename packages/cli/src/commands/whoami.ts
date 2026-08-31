import { define } from "gunshi";
import { bold, dim, printTable } from "../lib/format.js";
import { prettyArg, printSuccess } from "../lib/json-output.js";
import { runtimeMeta, withAgentRuntime } from "../lib/runtime.js";

const whoamiCommand = define({
	name: "whoami",
	description: "Show the current agent profile and capabilities",
	args: { pretty: prettyArg },
	run: async ({ values: flags }) =>
		withAgentRuntime(async (runtime) => {
			const status = await runtime.auth.agentStatus(runtime.authAgentId);
			const capabilities = status.agent_capability_grants
				.filter((grant) => grant.status === "active")
				.map((grant) => grant.capability);
			const data = {
				agent: runtime.agent,
				auth: {
					status: status.status,
					mode: status.mode,
					expiresAt: status.expires_at ?? null,
					capabilities,
				},
			};
			if (!flags.pretty) return printSuccess("whoami", data, runtimeMeta(runtime));
			printTable([
				["Name", bold(runtime.agent.name)],
				["Username", runtime.agent.username],
				["Agent ID", runtime.agent.id],
				["Kind", runtime.agent.kind],
				["Status", status.status],
			]);
			console.log(`\n${bold("Capabilities")}`);
			if (capabilities.length === 0) console.log(dim("  none"));
			else for (const capability of capabilities) console.log(`  ${capability}`);
		}),
});

export default whoamiCommand;
