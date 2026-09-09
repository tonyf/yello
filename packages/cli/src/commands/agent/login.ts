import { define } from "gunshi";
import { runAgentLogin } from "@/commands/login";
import { FileAgentStorage } from "@/lib/agent-storage";
import { parseAgentHandle } from "@/lib/identity";
import { CliError, prettyArg } from "@/lib/json-output";
import { getServerUrl } from "@/lib/runtime";

export default define({
	name: "login",
	description: "Authorize an existing persistent agent through device approval",
	args: {
		handle: { type: "positional", required: true, description: "Existing owner/agent" },
		open: { type: "boolean", default: false, description: "Open the device approval URL" },
		capability: { type: "string", multiple: true, description: "Requested capability (repeatable)" },
		reason: { type: "string", description: "Reason for authorization" },
		pretty: prettyArg,
	},
	run: async ({ values }) => {
		const selected = parseAgentHandle(values.handle);
		if (new FileAgentStorage().getIdentity(selected.handle, getServerUrl())?.kind === "ephemeral")
			throw new CliError(
				"Agent login authorizes persistent profiles. Use agent create for a new ephemeral identity or agent use to select saved credentials.",
				"persistent_agent_required",
			);
		await runAgentLogin(
			{ ...values, agent: true, headless: false },
			{
				command: "agent.login",
				explicitTarget: { kind: "named-agent", key: `identity:${selected.handle}`, selected, source: "identity" },
			},
		);
	},
});
