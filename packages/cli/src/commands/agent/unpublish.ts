import { define } from "gunshi";
import { sessionArg } from "@/lib/args";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { runtimeMeta, withAgentRuntime } from "@/lib/runtime";
export default define({
	name: "unpublish",
	description: "Make this agent private without revoking credentials",
	args: { session: sessionArg, pretty: prettyArg },
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const changed = runtime.agent.visibility !== "private";
			const profile = changed ? await runtime.api.unpublishSelf() : runtime.agent;
			if (values.pretty) console.log(`${runtime.agent.handle} is private.`);
			else printSuccess("agent.unpublish", { changed, profile }, runtimeMeta(runtime));
		}),
});
