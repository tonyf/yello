import { defineCommand, option } from "@bunli/core";
import { AUTH_TOKEN_ENV } from "@yellobook/core";
import { z } from "zod";
import { bold, dim, green, printTable } from "../../lib/format.js";
import { requireHumanRuntime, resolveOrg } from "../../lib/runtime.js";

function shellQuote(value: string) {
	return `'${value.replace(/'/g, "'\\''")}'`;
}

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
		mintApiKey: option(z.boolean().default(false), {
			description: "Also mint a legacy broad API key for this agent",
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
			mintToken: flags.mintApiKey ? true : undefined,
		});

		console.log(`${green("✓")} Agent created in ${bold(org.name)}`);
		printTable([
			["Agent User ID", result.agentUserId],
			["Agent Auth ID", result.agentAuthId],
			["Organization", org.name],
		]);
		if (result.agentToken) {
			console.log("\n  Run this in the agent environment:\n");
			console.log(`    export ${AUTH_TOKEN_ENV}=${shellQuote(result.agentToken)}\n`);
		} else {
			console.log(dim("No API key was minted. Run `yello login --agent` from the agent environment."));
		}
	},
});

export default createCommand;
