import { define } from "gunshi";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { selectSession } from "@/lib/session-service";

export default define({
	name: "use",
	description: "Assign an authorized identity to this native or explicit session",
	args: {
		pretty: prettyArg,
		handle: { type: "positional", required: true, description: "Authorized owner/agent" },
		session: { type: "string", description: "Explicit standalone session key" },
	},
	run: async ({ values }) => {
		const result = await selectSession(values.handle, values.session);

		if (values.pretty) {
			console.log(
				`Selected ${result.assignment.handle} for ${result.context.key} at ${result.assignment.serverUrl}.`,
			);

			if (result.delivery) console.log(JSON.stringify(result.delivery, null, 2));
		} else printSuccess("agent.use", result);
	},
});
