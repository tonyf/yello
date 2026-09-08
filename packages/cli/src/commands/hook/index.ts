import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { NativeHarness } from "@/lib/delivery/schemas";
import { serveChannel } from "@/lib/delivery/session-channel";
import { CliError, printSuccess } from "@/lib/json-output";
import { installHooks } from "@/lib/native-integration";

const install = define({
	name: "install",
	description: "Install native turn-boundary hooks",
	args: { harness: { type: "string", required: true }, config: { type: "string" } },
	run: ({ values, rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		const { harness, config } = values;
		const parsed = NativeHarness.safeParse(harness);
		if (!parsed.success) throw new CliError("Harness must be codex or claude.", "invalid_arguments");
		printSuccess("hook.install", installHooks(parsed.data, config));
	},
});
const run = define({
	name: "run",
	description: "Handle a native lifecycle event from stdin",
	args: { harness: { type: "string", required: true } },
});
const channel = define({
	name: "channel",
	description: "Serve the bound Claude session over stdio MCP",
	run: async ({ rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		await serveChannel();
	},
});
export default defineGroup({
	name: "hook",
	description: "Connect native harness hooks and channels",
	commands: [install, run, channel],
});
