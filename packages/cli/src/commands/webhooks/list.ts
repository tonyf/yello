import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, brand, dim } from "../../lib/format.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { findAgent, requireAuthenticatedRuntime, resolveRuntimeOrg } from "../../lib/runtime.js";
import { formatDate } from "./format.js";

const listCommand = defineCommand({
	name: "list",
	description: "List webhook endpoints for an agent",
	options: {
		agent: option(z.string(), {
			description: "Agent handle as org-slug/agent-username, agent name, or user ID",
		}),
		org: option(z.string().optional(), {
			description: "Target organization by name, slug, or id",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const org = await resolveRuntimeOrg(runtime, flags.org);
			const agents = await runtime.api.listAgents(org.id);
			const agent = findAgent(agents, flags.agent);
			if (!agent) throw new Error(`Agent "${flags.agent}" not found in ${org.name}.`);

			const endpoints = await runtime.api.listWebhookEndpoints({ memberId: agent.memberId });

			if (flags.json) {
				printJson(endpoints);
				return;
			}

			if (endpoints.length === 0) {
				console.log(dim(`No webhook endpoints for ${agent.name} in ${org.name}.`));
				return;
			}

			console.log(
				`${brand("▸ yello")} ${dim("webhook endpoints for")} ${bold(agent.name)} ${dim(`in ${org.name}`)}\n`,
			);
			for (const endpoint of endpoints) {
				console.log(`  ${bold(endpoint.url)}  ${dim(endpoint.status)}`);
				console.log(`  ${dim(`id: ${endpoint.id} · created: ${formatDate(endpoint.createdAt)}`)}`);
				console.log();
			}
		}),
});

export default listCommand;
