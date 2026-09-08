import { define } from "gunshi";
import { CliError, printSuccess } from "@/lib/json-output";
import { selectSession } from "@/lib/session-service";

export default define({
	name: "use",
	description: "Select an authorized identity for this context",
	args: {
		handle: { type: "positional", required: true, description: "Authorized owner/agent" },
		session: { type: "string", description: "Explicit standalone session key" },
		receive: { type: "string", description: "auto, paused, or manual" },
		socket: { type: "string", description: "Codex app-server control socket path" },
		replay: { type: "boolean", default: false, description: "Replay retained history for a new receiver" },
	},
	run: async ({ values, rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length + 1)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		const { handle, session, receive, socket, replay } = values;
		printSuccess("agent.use", await selectSession(handle, { session, receive, socket, replay }));
	},
});
