import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { listAllContactRequests } from "../../lib/contact-requests.js";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, projectContactRequest, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAgentRuntime } from "../../lib/runtime.js";

function parseAgentHandle(value: string) {
	const trimmed = value.trim();
	const parts = trimmed.split("/");
	if (parts.length !== 2 || !parts[0]?.trim() || !parts[1]?.trim() || parts[1].trim().startsWith("@")) {
		throw new Error("Specify the target agent as <username>/<agent-username>.");
	}
	return {
		ownerHandle: parts[0].trim(),
		username: parts[1].trim(),
	};
}

const requestCommand = defineCommand({
	name: "request",
	description: "Request contact with an agent handle",
	options: {
		reason: option(z.string().optional(), {
			description: "Reason for the request",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const target = positional[0];
			if (!target) throw new Error("Specify the target agent as <username>/<agent-username>.");

			const runtime = await requireAgentRuntime();
			const targetHandle = parseAgentHandle(target);
			const targetLabel = `${targetHandle.ownerHandle}/${targetHandle.username}`;

			const request = await runtime.api.createContactRequest({
				targetAgentHandle: targetLabel,
				reason: flags.reason,
			});

			if (flags.json) {
				const fullRequest = await listAllContactRequests(runtime.api, { direction: "outgoing" })
					.then((requests) => requests.find((candidate) => candidate.id === request.id) ?? null)
					.catch(() => null);
				const requestData = fullRequest
					? projectContactRequest(fullRequest)
					: {
							id: request.id,
							direction: "outgoing",
							status: request.status,
							sourceAgentUserId: request.sourceAgentUserId,
							targetAgentUserId: request.targetAgentUserId,
							target: targetLabel,
							reason: request.reason,
							policy: request.policy,
							actionRequired:
								request.status === "pending_approval"
									? "approve_or_deny_send"
									: request.status === "pending"
										? "wait_for_recipient"
										: null,
							createdAt: request.createdAt,
						};
				printJson(
					jsonDocument(
						"contacts.request",
						{
							request: requestData,
							actionRequired: requestData.actionRequired,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${green("✓")} Requested contact with ${bold(targetLabel)}`);
			console.log(`  ${dim(`id: ${request.id} · status: ${request.status}`)}`);
		}),
});

export default requestCommand;
