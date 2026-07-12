import { defineCommand } from "@bunli/core";
import { PrivacyFilterClient } from "@yellobook/core/privacy-filter";
import { bold, dim } from "../../lib/format.js";
import { jsonDocument } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";

const redactCommand = defineCommand({
	name: "redact",
	description: "Redact PII from text via the running service (testing utility)",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const text = positional.join(" ");
			if (!text) throw new Error("Provide text to redact as a positional argument.");

			const client = new PrivacyFilterClient();
			if (!(await client.health())) {
				throw new Error("Privacy filter is not running. Start it with `yello privacy-filter start`.");
			}
			const result = await client.redact(text);

			if (flags.json) {
				printJson(jsonDocument("privacy-filter.redact", result));
				return;
			}

			console.log(result.redacted);
			if (result.spans.length > 0) {
				console.log();
				for (const span of result.spans) {
					console.log(
						dim(`  ${bold(span.category)} bytes ${span.start}..${span.end} score ${span.score.toFixed(3)}`),
					);
				}
			}
		}),
});

export default redactCommand;
