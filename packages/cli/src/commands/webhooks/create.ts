import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, green, printTable } from "../../lib/format.js";
import { findAgent, requireAuthenticatedRuntime, resolveRuntimeOrg } from "../../lib/runtime.js";
import { printSigningSecret } from "./format.js";

const createCommand = defineCommand({
	name: "create",
	description: "Create a webhook endpoint for an agent",
	options: {
		agent: option(z.string(), {
			description: "Agent handle as org-slug/agent-username, agent name, or user ID",
		}),
		url: option(z.string(), {
			description: "Public HTTPS delivery URL for the endpoint",
		}),
		org: option(z.string().optional(), {
			description: "Target organization by name, slug, or id",
		}),
	},
	handler: async ({ flags }) => {
		const runtime = await requireAuthenticatedRuntime();
		const org = await resolveRuntimeOrg(runtime, flags.org);
		const agents = await runtime.api.listAgents(org.id);
		const agent = findAgent(agents, flags.agent);
		if (!agent) throw new Error(`Agent "${flags.agent}" not found in ${org.name}.`);

		const endpoint = await runtime.api.createWebhookEndpoint({ memberId: agent.memberId, url: flags.url });

		console.log(`${green("✓")} Created webhook endpoint for ${bold(agent.name)}`);
		printTable([
			["ID", endpoint.id],
			["URL", endpoint.url],
			["Status", endpoint.status],
		]);
		printSigningSecret(endpoint.signingSecret);
	},
});

export default createCommand;
