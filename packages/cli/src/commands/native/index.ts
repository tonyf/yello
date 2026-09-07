import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { serveSessionChannel } from "@/lib/delivery/session-channel";
import { CliError, printSuccess } from "@/lib/json-output";
import { installNative, nativeHarness, nativeHook } from "@/lib/native-integration";

const harnessArg = { type: "string", required: true, description: "codex or claude" } as const;
const install = define({
	name: "install",
	description: "Install native context and lifecycle hooks while preserving unrelated settings",
	args: {
		harness: harnessArg,
		config: { type: "string", description: "Native hooks/settings JSON path; defaults to the user configuration" },
	},
	run: ({ values }) => printSuccess("native.install", installNative(nativeHarness(values.harness), values.config)),
});
const hook = define({
	name: "hook",
	description: "Process native lifecycle input (invoked by installed hooks)",
	args: { harness: harnessArg },
	run: async ({ values }) => {
		const chunks: Buffer[] = [];
		let size = 0;
		for await (const chunk of process.stdin) {
			const data = Buffer.from(chunk);
			size += data.byteLength;
			if (size > 1024 * 1024) throw new CliError("Native hook input exceeds 1 MiB.", "invalid_hook_input");
			chunks.push(data);
		}
		const output = await nativeHook(
			nativeHarness(values.harness),
			JSON.parse(Buffer.concat(chunks).toString("utf8")),
		);
		process.stdout.write(`${JSON.stringify(output)}\n`);
	},
});
const channel = define({
	name: "channel",
	description: "Serve this Claude main session's Yello MCP channel",
	run: serveSessionChannel,
});
export default defineGroup({
	name: "native",
	description: "Install and run native session integrations",
	commands: [install, hook, channel],
});
