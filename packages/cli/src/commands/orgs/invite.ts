import { define } from "gunshi";
import { withPlanLimitHint } from "../../lib/billing.js";
import { bold, green, printTable } from "../../lib/format.js";
import { jsonDocument, projectOrganizationScope, runtimeMeta } from "../../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime } from "../../lib/runtime.js";
import { assertCanInviteOrganizationRole, resolveOrganizationScope } from "./helpers.js";

export const organizationInvitationRoles = ["member", "admin", "owner"] as const;

const inviteCommand = define({
	name: "invite",
	description: "Invite a member to an organization",
	args: {
		organization: {
			type: "positional",
			required: false,
			description: "Organization slug",
		},
		email: {
			type: "positional",
			required: false,
			description: "Email address to invite",
		},
		role: {
			type: "enum",
			choices: organizationInvitationRoles,
			description: "Role to grant (member, admin, or owner)",
			default: "member",
		},
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const slug = flags.organization;
			const email = flags.email;
			if (!slug) throw new Error("Specify an organization slug.");
			if (!email) throw new Error("Specify an email address to invite.");

			const runtime = await requireHumanRuntime();
			const scopes = await runtime.api.listUserScopes();
			const organization = resolveOrganizationScope(scopes, slug);
			assertCanInviteOrganizationRole(organization, flags.role);
			const invitation = await withPlanLimitHint(() =>
				runtime.api.inviteOrganizationMember(organization.id, email, flags.role),
			);

			if (flags.json) {
				printJson(
					jsonDocument(
						"orgs.invite",
						{
							organization: projectOrganizationScope(organization),
							invitation,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${green("✓")} Invited ${bold(invitation.email)} to ${bold(organization.slug)}`);
			printTable([
				["Invitation ID", invitation.id],
				["Role", invitation.role],
				["Status", invitation.status],
			]);
		}),
});

export default inviteCommand;
