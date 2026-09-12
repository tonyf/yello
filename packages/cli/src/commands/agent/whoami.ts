import { define } from "gunshi";
import { runAgentWhoami } from "@/commands/whoami";
import { sessionArg } from "@/lib/args";
import { prettyArg } from "@/lib/json-output";

export default define({
	name: "whoami",
	description: "Verify the effective agent and its capabilities with the server",
	args: { session: sessionArg, pretty: prettyArg },
	run: ({ values }) => runAgentWhoami(values.pretty),
});
