import { define } from "gunshi";
import { directoryDefaultQuestion, sharingDirectory } from "@/lib/agent-sharing";
import { sessionArg } from "@/lib/args";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { runtimeMeta, withAgentRuntime } from "@/lib/runtime";

export default define({
	name: "unpublish",
	description: "Make this agent private without revoking credentials",
	args: { session: sessionArg, pretty: prettyArg },
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const result = await runtime.api.unpublishSelf();

			const directoryDefault = directoryDefaultQuestion(
				sharingDirectory(runtime),
				{ visibility: "private", organizationId: result.organizationId },
				runtime.serverUrl,
			);

			if (values.pretty) {
				console.log(`${runtime.agent.handle} is private.`);

				if (directoryDefault) console.log(`${directoryDefault.question}\nTo save: ${directoryDefault.saveCommand}`);
			} else printSuccess("agent.unpublish", { ...result, directoryDefault }, runtimeMeta(runtime));
		}),
});
