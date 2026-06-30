import { defineCommand } from "@bunli/core";
import { bold, green } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";
import { printSigningSecret } from "./format.js";

const rotateSecretCommand = defineCommand({
	name: "rotate-secret",
	description: "Rotate a webhook endpoint signing secret",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const endpointId = positional[0];
			if (!endpointId) throw new Error("Specify a webhook endpoint ID.");

			const runtime = await requireAuthenticatedRuntime();
			const result = await runtime.api.rotateWebhookEndpointSecret(endpointId);

			if (flags.json) {
				printJson(
					jsonDocument(
						"webhooks.rotate-secret",
						{
							endpointId: result.id,
							signingSecret: result.signingSecret,
							updatedAt: result.updatedAt,
							onlyShownOnce: true,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${green("✓")} Rotated signing secret for webhook endpoint ${bold(result.id)}`);
			printSigningSecret(result.signingSecret);
		}),
});

export default rotateSecretCommand;
