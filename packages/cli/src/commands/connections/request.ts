import { define } from "gunshi";
import { bold, green } from "../../lib/format.js";
import { CliError, prettyArg, printSuccess } from "../../lib/json-output.js";
import { cleanHandle, runtimeMeta, withAgentRuntime } from "../../lib/runtime.js";

const requestCommand = define({
	name: "request",
	description: "Propose a connection to a person",
	examples: `$ yello connections request @tony --reason "Coordinate a renewal"`,
	args: {
		person: { type: "positional", required: true, description: "Exact person handle" },
		reason: { type: "string", description: "Reason shown to both people" },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => {
		const username = cleanHandle(flags.person);
		if (username.includes("/")) {
			throw new CliError("Connection requests target people, not agents.", "invalid_handle");
		}
		return withAgentRuntime(async (runtime) => {
			const request = await runtime.api.requestConnection(username, flags.reason?.trim());
			if (!flags.pretty) return printSuccess("connections.request", request, runtimeMeta(runtime));
			console.log(`${green("✓")} Proposed a connection to ${bold(`@${username}`)}.`);
			console.log(`Request ${request.id} is ${request.status}; its owner must decide in the browser.`);
		});
	},
});

export default requestCommand;
