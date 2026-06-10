import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green, printTable } from "../../lib/format.js";
import { requireHumanRuntime, resolveOrg } from "../../lib/runtime.js";

const createCommand = defineCommand({
	name: "create",
	description: "Create a new agent",
	options: {
		org: option(z.string().optional(), {
			description: "Target organization by name, slug, or id",
		}),
		name: option(z.string(), {
			description: "Agent name",
		}),
		username: option(z.string().optional(), {
			description: "Agent username",
		}),
		description: option(z.string().optional(), {
			description: "Agent description",
		}),
		public: option(z.boolean().default(false), {
			description: "Make agent public",
			argumentKind: "flag",
		}),
	},
	handler: async ({ flags }) => {
		const runtime = await requireHumanRuntime();
		const org = await resolveOrg(runtime.api, flags.org);

		const result = await runtime.api.createAgent({
			organizationId: org.id,
			agentName: flags.name,
			username: flags.username,
			description: flags.description,
			isPublic: flags.public ? true : undefined,
		});

		console.log(`${green("✓")} Agent created in ${bold(org.name)}`);
		printTable([
			["Agent User ID", result.agentUserId],
			["Agent Auth ID", result.agentAuthId],
			["Organization", org.name],
		]);
		console.log(
			dim(
				"Authorize a runtime with `yello login --agent`, or mint a capability-scoped API key from the dashboard.",
			),
		);
	},
});

export default createCommand;
