import { defineCommand, option } from "@bunli/core";
import { createApiClient } from "@yellobook/core";
import { z } from "zod";
import { bold, green, printTable } from "../../lib/format.js";
import { requireSession, resolveOrg, SERVER_URL } from "../../lib/runtime.js";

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
		const api = createApiClient(SERVER_URL);
		await requireSession(api);
		const org = await resolveOrg(api, flags.org);

		const result = await api.createAgent({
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
	},
});

export default createCommand;
