import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

const revokeCommand = defineCommand({
	name: "revoke",
	description: "Revoke a webhook endpoint",
	options: {
		yes: option(z.boolean().default(false), {
			description: "Skip the confirmation prompt",
			argumentKind: "flag",
		}),
	},
	handler: async ({ flags, positional, prompt }) => {
		const endpointId = positional[0];
		if (!endpointId) throw new Error("Specify a webhook endpoint ID.");

		if (!flags.yes) {
			const confirmed = await prompt.confirm(`Revoke webhook endpoint ${endpointId}?`, { default: false });
			if (!confirmed) {
				console.log(dim("Cancelled."));
				return;
			}
		}

		const runtime = await requireAuthenticatedRuntime();
		const result = await runtime.api.revokeWebhookEndpoint(endpointId);
		console.log(`${green("✓")} Revoked webhook endpoint ${bold(result.id)}`);
	},
});

export default revokeCommand;
