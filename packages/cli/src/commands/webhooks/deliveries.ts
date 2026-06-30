import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, brand, dim } from "../../lib/format.js";
import { jsonDocument, projectWebhookDeliveryAttempt, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";
import { formatDateTime, truncate } from "./format.js";

const deliveriesCommand = defineCommand({
	name: "deliveries",
	description: "List recent delivery attempts for a webhook endpoint",
	options: {
		status: option(z.string().optional(), {
			description: "Filter by delivery status: pending, failed, delivered, or dead_letter",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const endpointId = positional[0];
			if (!endpointId) throw new Error("Specify a webhook endpoint ID.");

			const runtime = await requireAuthenticatedRuntime();
			const attempts = await runtime.api.listWebhookDeliveryAttempts(endpointId);
			const visible = flags.status ? attempts.filter((attempt) => attempt.status === flags.status) : attempts;

			if (flags.json) {
				printJson(
					jsonDocument(
						"webhooks.deliveries",
						{
							endpointId,
							status: flags.status ?? null,
							deliveries: visible.map(projectWebhookDeliveryAttempt),
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			if (visible.length === 0) {
				const scope = flags.status ? `${flags.status} delivery attempts` : "delivery attempts";
				console.log(dim(`No ${scope} for endpoint ${endpointId}.`));
				return;
			}

			console.log(`${brand("▸ yello")} ${dim("delivery attempts for endpoint")} ${bold(endpointId)}\n`);
			for (const attempt of visible) {
				const response = attempt.responseStatus != null ? ` · response: ${attempt.responseStatus}` : "";
				const timing =
					attempt.status === "delivered"
						? `delivered: ${formatDateTime(attempt.deliveredAt)}`
						: `next attempt: ${formatDateTime(attempt.nextAttemptAt)}`;
				console.log(`  ${bold(attempt.id)}  ${dim(attempt.status)}`);
				console.log(`  ${dim(`attempts: ${attempt.attemptCount}${response} · ${timing}`)}`);
				if (attempt.lastError) console.log(`  ${dim(`last error: ${truncate(attempt.lastError, 80)}`)}`);
				console.log();
			}
		}),
});

export default deliveriesCommand;
