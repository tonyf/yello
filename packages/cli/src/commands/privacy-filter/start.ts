import { defineCommand, option } from "@bunli/core";
import { startPrivacyFilterDaemon, stopPrivacyFilterDaemon } from "@yellobook/core/privacy-filter";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";

const startCommand = defineCommand({
	name: "start",
	description: "Start the privacy filter service (detached; runs until `stop`)",
	options: {
		foreground: option(z.boolean().default(false), {
			description: "Run attached to this terminal instead of detaching",
			argumentKind: "flag",
		}),
		model: option(z.string().optional(), {
			description: "Path to model_q4.onnx (defaults to the ~/.cache/privacy-filter assets)",
		}),
		tokenizer: option(z.string().optional(), {
			description: "Path to tokenizer.json (must be given with --model)",
		}),
		timeout: option(z.coerce.number().default(30), {
			description: "Seconds to wait for the service to become healthy",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const result = await startPrivacyFilterDaemon({
				modelPath: flags.model,
				tokenizerPath: flags.tokenizer,
				foreground: flags.foreground,
				timeoutMs: flags.timeout * 1000,
			});

			if (flags.json) {
				printJson(
					jsonDocument("privacy-filter.start", {
						started: result.started,
						alreadyRunning: result.alreadyRunning,
						pid: result.pid,
						socketPath: result.socketPath,
						logFile: result.logFile,
					}),
				);
			} else if (result.alreadyRunning) {
				console.log(`${green("✓")} Privacy filter already running ${dim(`(pid ${result.pid})`)}`);
			} else {
				console.log(`${green("✓")} Privacy filter started ${dim(`(pid ${result.pid})`)}`);
				console.log(`  ${dim(`socket: ${result.socketPath}`)}`);
				console.log(`  ${dim(`logs:   ${result.logFile}`)}`);
			}

			if (result.child) {
				// Foreground mode: this process owns the daemon; stop it on Ctrl-C.
				if (!flags.json) console.log(dim(`\nRunning in the foreground — press Ctrl-C to stop.`));
				const child = result.child;
				const shutdown = () => {
					void stopPrivacyFilterDaemon().finally(() => process.exit(0));
				};
				process.on("SIGINT", shutdown);
				process.on("SIGTERM", shutdown);
				await new Promise<void>((resolve) => child.on("exit", () => resolve()));
				await stopPrivacyFilterDaemon();
				console.log(bold("Privacy filter exited."));
			}
		}),
});

export default startCommand;
