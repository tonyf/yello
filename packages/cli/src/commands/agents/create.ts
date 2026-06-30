import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { withPlanLimitHint } from "../../lib/billing.js";
import { dim, green, printTable } from "../../lib/format.js";
import { jsonDocument, projectOrganization, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime, resolveAccountOrg } from "../../lib/runtime.js";

const createCommand = defineCommand({
	name: "create",
	description: "Create a new agent",
	options: {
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
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireHumanRuntime();
			const org = await resolveAccountOrg(runtime.api);

			const result = await withPlanLimitHint(() =>
				runtime.api.createAgent({
					organizationId: org.id,
					agentName: flags.name,
					username: flags.username,
					description: flags.description,
					isPublic: flags.public ? true : undefined,
				}),
			);

			if (flags.json) {
				printJson(
					jsonDocument(
						"agents.create",
						{
							agentUserId: result.agentUserId,
							agentAuthId: result.agentAuthId,
							organization: projectOrganization(org),
							created: result.created,
							next: {
								runtimeAuthorization: "yello login --agent",
								apiKeyLocation: "dashboard",
							},
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${green("✓")} Agent created`);
			printTable([
				["Agent User ID", result.agentUserId],
				["Agent Auth ID", result.agentAuthId],
				["Owner", org.name],
			]);
			console.log(
				dim(
					"Authorize a runtime with `yello login --agent`, or mint a capability-scoped API key from the dashboard.",
				),
			);
		}),
});

export default createCommand;
