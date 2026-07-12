import { defineCommand } from "@bunli/core";
import { stopPrivacyFilterDaemon } from "@yellobook/core/privacy-filter";
import { dim, green } from "../../lib/format.js";
import { jsonDocument } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";

const stopCommand = defineCommand({
	name: "stop",
	description: "Stop the privacy filter service",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const result = await stopPrivacyFilterDaemon();

			if (flags.json) {
				printJson(
					jsonDocument("privacy-filter.stop", {
						stopped: result.stopped,
						wasRunning: result.wasRunning,
						pid: result.pid,
					}),
				);
				return;
			}

			if (result.wasRunning) {
				console.log(`${green("✓")} Privacy filter stopped ${dim(`(pid ${result.pid})`)}`);
			} else {
				console.log(dim("Privacy filter is not running."));
			}
		}),
});

export default stopCommand;
