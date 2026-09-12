import { define } from "gunshi";
import type { YelloApi } from "@/lib/api";
import { sessionArg } from "@/lib/args";
import { CliError, prettyArg, printSuccess } from "@/lib/json-output";
import { runtimeMeta, withAgentRuntime } from "@/lib/runtime";

export default define({
	name: "update",
	description: "Edit the effective agent's profile text",
	args: {
		name: { type: "string", description: "Set the display name" },
		description: { type: "string", description: "Set the description" },
		"clear-description": { type: "boolean", default: false, description: "Remove the description" },
		session: sessionArg,
		pretty: prettyArg,
	},
	run: ({ values }) => {
		if (values.description !== undefined && values["clear-description"])
			throw new CliError("Choose --description or --clear-description.", "invalid_arguments");

		const update: Parameters<YelloApi["updateSelf"]>[0] = {};

		if (values.name !== undefined) update.name = values.name;

		if (values.description !== undefined) update.description = values.description;
		else if (values["clear-description"]) update.description = null;

		if (!Object.keys(update).length)
			throw new CliError("Provide --name, --description, or --clear-description.", "invalid_arguments");

		return withAgentRuntime(async (runtime) => {
			const agent = await runtime.api.updateSelf(update);

			if (values.pretty) console.log(`Updated ${runtime.agent.handle}.`);
			else printSuccess("agent.update", agent, runtimeMeta(runtime));
		});
	},
});
