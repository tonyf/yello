import { define } from "gunshi";
import { bold, dim, green, printTable } from "../../lib/format.js";
import {
	jsonDocument,
	projectOrganizationMember,
	projectOrganizationScope,
	runtimeMeta,
} from "../../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../../lib/json-output.js";
import { confirm } from "../../lib/prompt.js";
import { requireHumanRuntime } from "../../lib/runtime.js";
import { resolveOrganizationScope } from "./helpers.js";

const removeCommand = define({
	name: "remove",
	description: "Remove an organization member",
	args: {
		organization: {
			type: "positional",
			required: false,
			description: "Organization slug",
		},
		member: {
			type: "positional",
			required: false,
			description: "Member ID or email address",
		},
		yes: {
			type: "boolean",
			short: "y",
			description: "Skip the interactive confirmation",
			default: false,
		},
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const slug = flags.organization;
			const memberIdOrEmail = flags.member;
			if (!slug) throw new Error("Specify an organization slug.");
			if (!memberIdOrEmail) throw new Error("Specify a member ID or email address to remove.");

			const runtime = await requireHumanRuntime();
			const scopes = await runtime.api.listUserScopes();
			const organization = resolveOrganizationScope(scopes, slug);

			// The only interactive gate in the CLI: org membership is human-facing and
			// removal is not undoable. Agent and --json callers are never prompted.
			const confirmed =
				flags.yes ||
				flags.json ||
				(await confirm(`Remove ${memberIdOrEmail} from ${organization.slug}?`, {
					default: false,
					fallback: true,
				}));
			if (!confirmed) {
				console.log(dim("Aborted."));
				return;
			}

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
