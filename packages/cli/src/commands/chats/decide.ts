import { define } from "gunshi";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime } from "../../lib/runtime.js";

function decisionCommand(action: "approve" | "deny") {
	const status = action === "approve" ? ("approved" as const) : ("denied" as const);
	return define({
		name: action,
		description:
			action === "approve"
				? "Approve a pending PII share request (human sessions only)"
				: "Deny a pending PII share request (human sessions only)",
		args: {
			request: {
				type: "positional",
				required: false,
				description: "Share request ID",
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
				const requestId = flags.request;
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
