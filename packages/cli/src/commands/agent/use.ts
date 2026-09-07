import { define } from "gunshi";
import { printSuccess } from "@/lib/json-output";
import { selectSession } from "@/lib/session-service";

export default define({
	name: "use",
	description: "Select an authorized identity and reconcile this context's native delivery",
	args: {
		handle: { type: "positional", required: true, description: "Existing authorized owner/agent" },
		receive: { type: "string", description: "auto, paused, or manual; existing preferences are preserved" },
		socket: { type: "string", description: "Existing Codex app-server control socket" },
		replay: {
			type: "boolean",
			default: false,
			description: "Replay retained history when first creating this receiver",
		},
	},
	run: async ({ values }) => printSuccess("agent.use", await selectSession(values.handle, values)),
});
