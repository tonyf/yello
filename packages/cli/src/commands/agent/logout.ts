import { define } from "gunshi";
import { runNamedAgentLogout } from "@/commands/logout";
import { prettyArg } from "@/lib/json-output";

export default define({
	name: "logout",
	description: "Revoke and remove an agent's saved runtime credentials",
	args: { handle: { type: "positional", required: true, description: "Saved owner/agent" }, pretty: prettyArg },
	run: ({ values }) => runNamedAgentLogout(values.handle, values.pretty),
});
