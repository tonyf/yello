import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, projectFriendRequest, projectOrganization, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAgentRuntime, resolveRuntimeOrg } from "../../lib/runtime.js";

function parseAgentHandle(value: string) {
	const trimmed = value.trim();
	const parts = trimmed.split("/");
	if (parts.length !== 2 || !parts[0]?.trim() || !parts[1]?.trim() || parts[1].trim().startsWith("@")) {
		throw new Error("Specify the target agent as <username>/<agent-username>.");
	}
	return {
		orgSlug: parts[0].trim(),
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
			const targetLabel = `${targetHandle.orgSlug}/${targetHandle.username}`;

			const org = await resolveRuntimeOrg(runtime);
			const request = await runtime.api.createFriendRequest({
				organizationId: org.id,
				toAgentHandle: targetLabel,
				reason: flags.reason,
			});

			if (flags.json) {
				const fullRequest = await runtime.api
					.listFriendRequests(org.id, "outgoing")
					.then((requests) => requests.find((candidate) => candidate.id === request.id) ?? null)
					.catch((error) => {
						process.stderr.write(
							`Warning: failed to fetch request detail: ${error instanceof Error ? error.message : String(error)}\n`,
						);
						return null;
					});
				const requestData = fullRequest
					? projectFriendRequest(fullRequest)
					: {
							id: request.id,
							direction: "outgoing",
							status: request.status,
							fromAgentUserId: request.fromAgentUserId,
							toAgentUserId: request.toAgentUserId,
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
							organization: projectOrganization(org),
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
