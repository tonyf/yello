import { define } from "gunshi";
import { runAgentLogin } from "@/commands/login";
import { parseAgentHandle } from "@/lib/identity";
import { prettyArg } from "@/lib/json-output";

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
		await runAgentLogin(
			{ ...values, agent: true, headless: false },
			{
				command: "agent.login",
				explicitTarget: { kind: "named-agent", key: `identity:${selected.handle}`, selected, source: "identity" },
			},
		);
	},
});
