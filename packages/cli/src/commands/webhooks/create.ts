import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { withPlanLimitHint } from "../../lib/billing.js";
import { bold, green, printTable } from "../../lib/format.js";
import { jsonDocument, projectWebhookEndpoint, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { findAgent, requireAuthenticatedRuntime, resolveRuntimeOrg } from "../../lib/runtime.js";
import { printSigningSecret } from "./format.js";

const createCommand = defineCommand({
	name: "create",
	description: "Create a webhook endpoint for an agent",
	options: {
		agent: option(z.string(), {
			description: "Agent handle as <username>/<agent-username>, agent name, or user ID",
		}),
		url: option(z.string(), {
			description: "Public HTTPS delivery URL for the endpoint",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const org = await resolveRuntimeOrg(runtime);
			const agents = await runtime.api.listAgents(org.id);
			const agent = findAgent(agents, flags.agent);
			if (!agent) throw new Error(`Agent "${flags.agent}" not found.`);

			const endpoint = await withPlanLimitHint(() =>
				runtime.api.createWebhookEndpoint({ memberId: agent.memberId, url: flags.url }),
			);

			if (flags.json) {
				printJson(
					jsonDocument(
						"webhooks.create",
						{
							endpoint: projectWebhookEndpoint(endpoint, agent, org),
							signingSecret: endpoint.signingSecret,
							onlyShownOnce: true,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${green("✓")} Created webhook endpoint for ${bold(agent.name)}`);
			printTable([
				["ID", endpoint.id],
				["URL", endpoint.url],
				["Status", endpoint.status],
			]);
			printSigningSecret(endpoint.signingSecret);
		}),
});

export default createCommand;
