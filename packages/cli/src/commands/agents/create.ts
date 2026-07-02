import { defineCommand, option } from "@bunli/core";
import type { UserScope } from "@yellobook/core";
import { z } from "zod";
import { withPlanLimitHint } from "../../lib/billing.js";
import { dim, green, printTable } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime } from "../../lib/runtime.js";

type OrganizationScope = Extract<UserScope, { type: "organization" }>;

function isOrganizationScope(scope: UserScope): scope is OrganizationScope {
	return scope.type === "organization";
}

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
		org: option(z.string().optional(), {
			description: "Organization slug to own the agent",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireHumanRuntime();
			const scopes = await runtime.api.getMyScopes();
			const orgScope = flags.org
				? scopes.scopes.find(
						(scope): scope is OrganizationScope => isOrganizationScope(scope) && scope.slug === flags.org,
					)
				: null;
			if (flags.org && !orgScope) {
				throw new Error(`Organization "${flags.org}" not found in your scopes.`);
			}
			if (orgScope && !["owner", "admin"].includes(orgScope.role)) {
				throw new Error(`Only organization owners and admins can create agents in "${orgScope.slug}".`);
			}
			const owner = orgScope
				? { type: "organization" as const, organizationId: orgScope.id }
				: { type: "user" as const };

			const result = await withPlanLimitHint(() =>
				runtime.api.createAgent({
					agentName: flags.name,
					username: flags.username,
					description: flags.description,
					isPublic: flags.public ? true : undefined,
					owner,
				}),
			);
			const ownerLabel = orgScope ? orgScope.name : "Personal";

			if (flags.json) {
				printJson(
					jsonDocument(
						"agents.create",
						{
							agentUserId: result.agentUserId,
							agentAuthId: result.agentAuthId,
							owner: result.owner,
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
				["Owner", ownerLabel],
			]);
			console.log(
				dim(
					"Authorize a runtime with `yello login --agent`, or mint a capability-scoped API key from the dashboard.",
				),
			);
		}),
});

export default createCommand;
