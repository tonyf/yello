import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime } from "../../lib/runtime.js";

const revokeCommand = defineCommand({
	name: "revoke",
	description: "Revoke an approved sharing grant; historical reveals of the value go dark (human sessions only)",
	options: {
		chat: option(z.string(), {
			description: "Chat ID",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const grantId = positional[0];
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
