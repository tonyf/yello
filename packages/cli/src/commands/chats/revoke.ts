import { define } from "gunshi";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime } from "../../lib/runtime.js";

const revokeCommand = define({
	name: "revoke",
	description: "Revoke an approved sharing grant; historical reveals of the value go dark (human sessions only)",
	args: {
		grant: {
			type: "positional",
			required: false,
			description: "Grant ID",
		},
		chat: {
			type: "string",
			description: "Chat ID",
			required: true,
		},
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const grantId = flags.grant;
			if (!grantId) throw new Error("Specify a grant ID.");
			const runtime = await requireHumanRuntime();
			const grant = await runtime.api.revokeChatGrant(flags.chat, grantId);

			if (flags.json) {
				printJson(
					jsonDocument(
						"chats.grants.revoke",
						{
							chatId: flags.chat,
							grant: {
								id: grant.id,
								category: grant.category,
								valueHash: grant.valueHash,
								createdAt: grant.createdAt,
								revokedAt: grant.revokedAt,
							},
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${green("✓")} Revoked ${bold(grant.category)} grant ${bold(grantId)}`);
			console.log(dim("  The sender needs a new approval before sharing this value again."));
		}),
});

export default revokeCommand;
