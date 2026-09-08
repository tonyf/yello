import { define } from "gunshi";
import { resolveCommandIdentity } from "@/lib/identity";
import { prettyArg } from "@/lib/json-output";
import { runAgentLogout, runHumanLogout } from "@/lib/logout";

const logoutCommand = define({
	name: "logout",
	description: "Revoke and forget a human or agent session",
	args: {
		agent: { type: "boolean", description: "Revoke and forget the current agent session", default: false },
		pretty: prettyArg,
	},
	run: async ({ values: { agent, pretty } }) =>
		resolveCommandIdentity(agent) === "agent" ? runAgentLogout(pretty) : runHumanLogout(pretty),
});

export default logoutCommand;
