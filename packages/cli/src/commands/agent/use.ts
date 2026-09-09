import { define } from "gunshi";
import { printSuccess } from "@/lib/json-output";
import { selectSession } from "@/lib/session-service";

export default define({
	name: "use",
	description: "Assign an authorized identity to this native or explicit session",
	args: {
		handle: { type: "positional", required: true, description: "Authorized owner/agent" },
		session: { type: "string", description: "Explicit standalone session key" },
	},
	run: async ({ values }) => printSuccess("agent.use", await selectSession(values.handle, values.session)),
});
