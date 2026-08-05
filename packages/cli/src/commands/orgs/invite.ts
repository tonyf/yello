import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { withPlanLimitHint } from "../../lib/billing.js";
import { bold, green, printTable } from "../../lib/format.js";
import { jsonDocument, projectOrganizationScope, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime } from "../../lib/runtime.js";
import { assertCanInviteOrganizationRole, resolveOrganizationScope } from "./helpers.js";

export const organizationInvitationRoleSchema = z.enum(["member", "admin", "owner"]).default("member");

const inviteCommand = defineCommand({
	name: "invite",
	description: "Invite a member to an organization",
	options: {
		role: option(organizationInvitationRoleSchema, {
			description: "Role to grant (member, admin, or owner)",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const slug = positional[0];
			const email = positional[1];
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
