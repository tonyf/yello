import { define } from "gunshi";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { sessionStatus } from "@/lib/session-service";

export default define({
	name: "status",
	description: "Inspect this session's identity assignment without changing it",
	args: { pretty: prettyArg, session: { type: "string", description: "Explicit standalone session key" } },
	run: async ({ values }) => {
		const result = await sessionStatus(values.session);

		if (!values.pretty) return printSuccess("agent.status", result);
		console.log(`Session: ${result.context.key}\nState: ${result.state}`);
		const identity = result.assignment ?? result.provisioning;

		if (identity) console.log(`Agent: ${identity.handle ?? "unknown"}\nServer: ${identity.serverUrl}`);

		if (result.startup) {
			console.log(`Startup: ${result.startup.phase}\nAttempt: ${result.startup.attemptId}`);

			if (result.startup.failure) console.log(`Startup failure: ${result.startup.failure.code}`);
		}

		for (const warning of result.warnings) console.log(`${warning.code}: ${warning.message}`);
	},
});
