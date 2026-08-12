import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime } from "../../lib/runtime.js";

function decisionCommand(action: "approve" | "deny") {
	const status = action === "approve" ? ("approved" as const) : ("denied" as const);
	return defineCommand({
		name: action,
		description:
			action === "approve"
				? "Approve a pending PII share request (human sessions only)"
				: "Deny a pending PII share request (human sessions only)",
		options: {
			chat: option(z.string(), {
				description: "Chat ID",
			}),
			json: jsonFlag,
		},
		handler: async ({ flags, positional }) =>
			withJsonErrors(flags.json, async () => {
				const requestId = positional[0];
				if (!requestId) throw new Error("Specify a share request ID.");
				const runtime = await requireHumanRuntime();
				const { grantId, ...request } = await runtime.api.decideChatPermissionRequest(
					flags.chat,
					requestId,
					status,
				);

				if (flags.json) {
					printJson(
						jsonDocument(
							`chats.permissions.${action}`,
							{ chatId: flags.chat, request, grantId },
							runtimeMeta(runtime),
						),
					);
					return;
				}

				console.log(
					`${green("✓")} ${action === "approve" ? "Approved" : "Denied"} share request ${bold(requestId)}` +
						`${grantId ? ` ${dim(`· grant: ${grantId}`)}` : ""}`,
				);
			}),
	});
}

export const approveCommand = decisionCommand("approve");
export const denyCommand = decisionCommand("deny");
