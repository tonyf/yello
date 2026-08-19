import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { withPlanLimitHint } from "../../lib/billing.js";
import { bold, brand, dim, green, printTable } from "../../lib/format.js";
import {
	jsonDocument,
	projectOrganizationScope,
	projectOrganizationTeam,
	runtimeMeta,
} from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime } from "../../lib/runtime.js";
import { resolveOrganizationScope, resolveOrganizationTeam } from "./helpers.js";

const teamsCommand = defineCommand({
	name: "teams",
	description: "List, create, or delete organization teams",
	options: {
		yes: option(z.boolean().default(false), {
			description: "Skip the interactive confirmation on delete",
			short: "y",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional, prompt }) =>
		withJsonErrors(flags.json, async () => {
			const action =
				positional[0] === "create" || positional[0] === "delete" || positional[0] === "list"
					? positional[0]
					: "list";
			const slug = action === "list" && positional[0] !== "list" ? positional[0] : positional[1];
			if (!slug) throw new Error("Specify an organization slug.");

			const runtime = await requireHumanRuntime();
			const scopes = await runtime.api.listUserScopes();
			const organization = resolveOrganizationScope(scopes, slug);

			if (action === "create") {
				const name = positional.slice(2).join(" ").trim();
				if (!name) throw new Error("Specify a team name.");
				const team = await withPlanLimitHint(() => runtime.api.createTeam(organization.id, name));

				if (flags.json) {
					printJson(
						jsonDocument(
							"orgs.teams.create",
							{
								organization: projectOrganizationScope(organization),
								team: projectOrganizationTeam(team),
							},
							runtimeMeta(runtime),
						),
					);
					return;
				}

				console.log(`${green("✓")} Created team ${bold(team.name)} in ${bold(organization.slug)}`);
				printTable([
					["Team ID", team.id],
					["Organization ID", team.organizationId],
				]);
				return;
			}

			const teams = await runtime.api.listTeams(organization.id);

			if (action === "delete") {
				const teamQuery = positional.slice(2).join(" ").trim();
				if (!teamQuery) throw new Error("Specify a team ID or name to delete.");
				const team = resolveOrganizationTeam(teams, teamQuery);

				// Human-facing and not undoable; agent and --json callers are never prompted.
				const confirmed =
					flags.yes ||
					flags.json ||
					(await prompt.confirm(`Delete team ${team.name} from ${organization.slug}?`, {
						default: false,
						fallbackValue: true,
					}));
				if (!confirmed) {
					console.log(dim("Aborted."));
					return;
				}

				const result = await runtime.api.deleteTeam(team.id, organization.id);

				if (flags.json) {
					printJson(
						jsonDocument(
							"orgs.teams.delete",
							{
								organization: projectOrganizationScope(organization),
								team: projectOrganizationTeam(team),
								deleted: true,
								message: result.message,
							},
							runtimeMeta(runtime),
						),
					);
					return;
				}

				console.log(`${green("✓")} Deleted team ${bold(team.name)} from ${bold(organization.slug)}`);
				printTable([
					["Team ID", team.id],
					["Message", result.message],
				]);
				return;
			}

			if (flags.json) {
				printJson(
					jsonDocument(
						"orgs.teams",
						{
							organization: projectOrganizationScope(organization),
							teams: teams.map((team) => projectOrganizationTeam(team)),
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${brand("▸ yello")} ${dim("org teams")} ${bold(organization.slug)}\n`);
			if (teams.length === 0) {
				console.log(dim("No teams."));
				return;
			}

			for (const team of teams) {
				console.log(bold(team.name));
				printTable([
					["Team ID", team.id],
					["Organization ID", team.organizationId],
				]);
			}
		}),
});

export default teamsCommand;
