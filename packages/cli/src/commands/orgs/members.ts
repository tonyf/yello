import { defineCommand } from "@bunli/core";
import { bold, brand, dim, printTable } from "../../lib/format.js";
import {
	jsonDocument,
	projectOrganizationMember,
	projectOrganizationScope,
	runtimeMeta,
} from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime } from "../../lib/runtime.js";
import { resolveOrganizationScope } from "./helpers.js";

const membersCommand = defineCommand({
	name: "members",
	description: "List organization members",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const slug = positional[0];
			if (!slug) throw new Error("Specify an organization slug.");

			const runtime = await requireHumanRuntime();
			const scopes = await runtime.api.listUserScopes();
			const organization = resolveOrganizationScope(scopes, slug);
			const result = await runtime.api.listOrganizationMembers(organization.id);

			if (flags.json) {
				printJson(
					jsonDocument(
						"orgs.members",
						{
							organization: projectOrganizationScope(organization),
							members: result.members.map((member) => projectOrganizationMember(member)),
							total: result.total,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${brand("▸ yello")} ${dim("org members")} ${bold(organization.slug)}\n`);
			if (result.members.length === 0) {
				console.log(dim("No members."));
				return;
			}

			for (const member of result.members) {
				console.log(
					`${bold(member.user?.name ?? member.userId)} ${member.user?.email ? dim(member.user.email) : ""}`,
				);
				printTable([
					["Member ID", member.id],
					["User ID", member.userId],
					["Role", member.role],
				]);
			}
		}),
});

export default membersCommand;
