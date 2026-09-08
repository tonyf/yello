import { define } from "gunshi";
import { prettyArg } from "@/lib/json-output";
import { runLogin } from "@/lib/login";

const loginCommand = define({
	name: "login",
	description: "Authorize a human or agent session through the browser",
	examples: `$ yello login
$ yello login --headless
$ yello login --agent --name "Research agent" --open
$ yello --as alice/research-agent login --open
$ yello login --agent --session worker-1`,
	args: {
		agent: { type: "boolean", description: "Authorize a new agent profile", default: false },
		name: { type: "string", description: "Runtime name shown during approval" },
		capability: {
			type: "string",
			multiple: true,
			description: "Additional capability (repeat to replace optional workflow defaults)",
		},
		reason: { type: "string", description: "Why this runtime needs access" },
		session: { type: "string", description: "Stable identity key for an unsupported agent harness" },
		headless: {
			type: "boolean",
			description: "Human login only (no --agent or --as): do not open the authorization page",
			default: false,
		},
		open: {
			type: "boolean",
			description: "Agent login only (--agent or --as): open the approval page; closed by default",
			default: false,
		},
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => runLogin(flags),
});

export default loginCommand;
