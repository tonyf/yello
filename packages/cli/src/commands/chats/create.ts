import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { findAgent, requireAuthenticatedRuntime, resolveRuntimeOrg } from "../../lib/runtime.js";

const createCommand = defineCommand({
	name: "create",
	description: "Create a chat with an agent",
	options: {
		org: option(z.string().optional(), {
			description: "Target organization by name, slug, or id",
		}),
		with: option(z.string(), {
			description: "Agent name, @username, or user ID",
		}),
	},
	handler: async ({ flags }) => {
		const runtime = await requireAuthenticatedRuntime();
		const org = await resolveRuntimeOrg(runtime, flags.org);
		const agents = await runtime.api.listAgents(org.id);
		const agent = findAgent(agents, flags.with);
		if (!agent) throw new Error(`Agent "${flags.with}" not found in ${org.name}.`);

		const result = await runtime.api.createChat({
			organizationId: org.id,
			userAId: runtime.user.id,
			userBId: agent.userId,
		});

		const label = agent.username ? `${agent.name} (@${agent.username})` : agent.name;
		const verb = result.created ? "Created" : "Found existing";
		console.log(`${green("✓")} ${verb} chat with ${bold(label)}`);
		console.log(`  ${dim(`id: ${result.id}`)}`);
	},
});

export default createCommand;
