import { defineCommand } from "@bunli/core";
import { getPrivacyFilterStatus, PRIVACY_FILTER_BIN_ENV } from "@yellobook/core/privacy-filter";
import { bold, dim, green, red } from "../../lib/format.js";
import { jsonDocument } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";

const statusCommand = defineCommand({
	name: "status",
	description: "Show privacy filter service status",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const status = await getPrivacyFilterStatus();

			if (flags.json) {
				printJson(jsonDocument("privacy-filter.status", status));
				return;
			}

			console.log(`${bold("Privacy filter")} ${status.healthy ? green("● running") : red("○ stopped")}\n`);
			const rows: [string, string][] = [
				["Socket", status.socketPath],
				["Binary", status.binary ?? `not found (install, or set ${PRIVACY_FILTER_BIN_ENV})`],
				[
					"Model assets",
					status.assets.present ? status.assets.dir : `missing from ${status.assets.dir} (run \`install\`)`,
				],
			];
			if (status.pid !== null) {
				const suffix = !status.pidAlive
					? " (dead — stale state)"
					: status.pidMatchesState
						? ""
						: " (does not match state)";
				rows.splice(1, 0, ["PID", `${status.pid}${suffix}`]);
			}
			if (status.startedAt) rows.push(["Started", status.startedAt]);
			rows.push(["Logs", status.logFile]);
			for (const [label, value] of rows) {
				console.log(`  ${dim(`${label.padEnd(13)}`)}${value}`);
			}
			if (!status.healthy) {
				console.log(`\n${dim("Start it with `yello privacy-filter start`.")}`);
			}
		}),
});

export default statusCommand;
