import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

const revokeCommand = defineCommand({
	name: "revoke",
	description: "Revoke an agent runtime link by ID",
	options: {
		yes: option(z.boolean().default(false), {
			description: "Skip the confirmation prompt",
			argumentKind: "flag",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional, prompt }) =>
		withJsonErrors(flags.json, async () => {
			const runtimeLinkId = positional[0];
			if (!runtimeLinkId) throw new Error("Specify a runtime link ID.");
			const runtime = await requireAuthenticatedRuntime();

			if (!flags.yes) {
				const confirmed = await prompt.confirm(`Revoke agent runtime ${runtimeLinkId}?`, { default: false });
				if (!confirmed) {
					if (flags.json) {
						printJson(
							jsonDocument(
								"runtimes.revoke",
								{ runtimeLinkId, revoked: false, cancelled: true },
								runtimeMeta(runtime),
							),
						);
						return;
					}
					console.log(dim("Cancelled."));
					return;
				}
			}

			await runtime.api.revokeAgentRuntime(runtimeLinkId);
			if (flags.json) {
				printJson(jsonDocument("runtimes.revoke", { runtimeLinkId, revoked: true }, runtimeMeta(runtime)));
				return;
			}
			console.log(`${green("✓")} Revoked agent runtime ${bold(runtimeLinkId)}`);
		}),
});

export default revokeCommand;
