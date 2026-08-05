import { defineCommand } from "@bunli/core";
import { bold, green, printTable } from "../../lib/format.js";
import {
	jsonDocument,
	projectOrganizationMember,
	projectOrganizationScope,
	runtimeMeta,
} from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime } from "../../lib/runtime.js";
import { resolveOrganizationScope } from "./helpers.js";

const removeCommand = defineCommand({
	name: "remove",
	description: "Remove an organization member",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const slug = positional[0];
			const memberIdOrEmail = positional[1];
			if (!slug) throw new Error("Specify an organization slug.");
			if (!memberIdOrEmail) throw new Error("Specify a member ID or email address to remove.");

			const runtime = await requireHumanRuntime();
			const scopes = await runtime.api.listUserScopes();
			const organization = resolveOrganizationScope(scopes, slug);
			const result = await runtime.api.removeOrganizationMember(organization.id, memberIdOrEmail);

			if (flags.json) {
				printJson(
					jsonDocument(
						"orgs.remove",
						{
							organization: projectOrganizationScope(organization),
							member: projectOrganizationMember(result.member),
							removed: true,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${green("✓")} Removed member from ${bold(organization.slug)}`);
			printTable([
				["Member ID", result.member.id],
				["User ID", result.member.userId],
				["Role", result.member.role],
			]);
		}),
});

export default removeCommand;
