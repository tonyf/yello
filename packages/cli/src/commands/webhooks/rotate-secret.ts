import { defineCommand } from "@bunli/core";
import { bold, green } from "../../lib/format.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";
import { printSigningSecret } from "./format.js";

const rotateSecretCommand = defineCommand({
	name: "rotate-secret",
	description: "Rotate a webhook endpoint signing secret",
	handler: async ({ positional }) => {
		const endpointId = positional[0];
		if (!endpointId) throw new Error("Specify a webhook endpoint ID.");

		const runtime = await requireAuthenticatedRuntime();
		const result = await runtime.api.rotateWebhookEndpointSecret(endpointId);

		console.log(`${green("✓")} Rotated signing secret for webhook endpoint ${bold(result.id)}`);
		printSigningSecret(result.signingSecret);
	},
});

export default rotateSecretCommand;
