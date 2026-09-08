import { define } from "gunshi";
import { CliError, printSuccess } from "@/lib/json-output";
import { sessionStatus } from "@/lib/session-service";

export default define({
	name: "status",
	description: "Show this context's assignment and delivery status",
	args: { session: { type: "string", description: "Explicit standalone session key" } },
	run: ({ values, rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		const { session } = values;
		printSuccess("agent.status", sessionStatus(session));
	},
});
