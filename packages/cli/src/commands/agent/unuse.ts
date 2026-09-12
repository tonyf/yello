import { define } from "gunshi";
import { sessionArg } from "@/lib/args";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { unselectSession } from "@/lib/session-service";

export default define({
	name: "unuse",
	description: "Clear the session selection without revoking credentials",
	args: { session: sessionArg, pretty: prettyArg },
	run: ({ values }) => {
		const result = unselectSession(values.session);

		if (values.pretty) console.log(`No agent selected for ${result.context.key}. Credentials preserved.`);
		else printSuccess("agent.unuse", result);
	},
});
