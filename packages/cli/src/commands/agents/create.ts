import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { withPlanLimitHint } from "../../lib/billing.js";
import { dim, green, printTable } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime } from "../../lib/runtime.js";
import { resolveOrganizationScope, resolveOrganizationTeam } from "../orgs/helpers.js";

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
			description: "External agent description",
		}),
		"internal-description": option(z.string().optional(), {
			description: "Internal description for the owning team",
		}),
		public: option(z.boolean().default(false), {
			description: "Make agent public",
			argumentKind: "flag",
		}),
		org: option(z.string().optional(), {
			description: "Organization slug to own the agent",
		}),
		team: option(z.string().optional(), {
			description: "Organization team name or ID",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			if (flags.team && !flags.org) throw new Error("Specify --org when using --team.");

			const runtime = await requireHumanRuntime();
			const scopes = await runtime.api.getMyScopes();
			const orgScope = flags.org ? resolveOrganizationScope(scopes, flags.org) : null;
			if (orgScope && !orgScope.canManage) {
				throw new Error(`Only organization owners and admins can create agents in "${orgScope.slug}".`);
			}
			const team =
				flags.team && orgScope
					? resolveOrganizationTeam(await runtime.api.listTeams(orgScope.id), flags.team)
					: null;
			const owner = orgScope
				? { type: "organization" as const, organizationId: orgScope.id, ...(team ? { teamId: team.id } : {}) }
				: { type: "user" as const };

			const result = await withPlanLimitHint(() =>
				runtime.api.createAgent({
					agentName: flags.name,
					username: flags.username,
					description: flags.description,
					internalDescription: flags["internal-description"],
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
				...(team ? ([["Team", `${team.name} (${team.id})`]] as [string, string][]) : []),
			]);
			console.log(
				dim(
					"Authorize a runtime with `yello login --agent`, or mint a capability-scoped API key from the dashboard.",
				),
			);
		}),
});

export default createCommand;
