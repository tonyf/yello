import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

const revokeCommand = defineCommand({
	name: "revoke",
	description: "Revoke a webhook endpoint",
	options: {
		yes: option(z.boolean().default(false), {
			description: "Skip the confirmation prompt",
			argumentKind: "flag",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional, prompt }) =>
		withJsonErrors(flags.json, async () => {
			const endpointId = positional[0];
			if (!endpointId) throw new Error("Specify a webhook endpoint ID.");
			const runtime = await requireAuthenticatedRuntime();

			if (!flags.yes) {
				const confirmed = await prompt.confirm(`Revoke webhook endpoint ${endpointId}?`, { default: false });
				if (!confirmed) {
					if (flags.json) {
						printJson(
							jsonDocument(
								"webhooks.revoke",
								{ endpointId, revoked: false, cancelled: true },
								runtimeMeta(runtime),
							),
						);
						return;
					}
					console.log(dim("Cancelled."));
					return;
				}
			}

			const result = await runtime.api.revokeWebhookEndpoint(endpointId);
			if (flags.json) {
				printJson(
					jsonDocument(
						"webhooks.revoke",
						{
							endpointId: result.id,
							revoked: result.revoked,
							revokedAt: result.revokedAt ?? null,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}
			console.log(`${green("✓")} Revoked webhook endpoint ${bold(result.id)}`);
		}),
});

export default revokeCommand;
