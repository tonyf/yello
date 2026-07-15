import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, projectActingAgent, projectSearchAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import {
	assertRequestableDirectoryTarget,
	directAgentSelector,
	resolveActingAgent,
	resolveDirectoryTarget,
} from "../../lib/relationships.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

const requestCommand = defineCommand({
	name: "request",
	description: "Request contact with a directory agent by full handle or user ID",
	options: {
		as: option(z.string().optional(), {
			description: "Act as a managed agent (required when your human account manages more than one)",
		}),
		reason: option(z.string().optional(), { description: "Reason for the request" }),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const target = positional[0];
			if (!target) throw new Error("Specify a directory agent handle or user ID.");
			const runtime = await requireAuthenticatedRuntime();
			const actingAgent = await resolveActingAgent(runtime, flags.as);
			const peer = runtime.mode === "human" ? await resolveDirectoryTarget(runtime, actingAgent, target) : null;
			if (peer) assertRequestableDirectoryTarget(peer);
			const selector = directAgentSelector(target);
			const request = await runtime.api.createContactRequest({
				sourceAgentUserId: runtime.mode === "human" ? actingAgent.userId : undefined,
				...(peer
					? { targetAgentUserId: peer.userId }
					: selector.kind === "user_id"
						? { targetAgentUserId: selector.value }
						: { targetAgentHandle: selector.value }),
				reason: flags.reason,
			});
			const peerProjection = peer
				? projectSearchAgent(peer)
				: {
						userId: request.targetAgentUserId,
						handle: selector.kind === "handle" ? selector.value : null,
					};

			if (flags.json) {
				printJson(
					jsonDocument(
						"contactRequests.request",
						{
							actingAgent: projectActingAgent(actingAgent),
							peer: peerProjection,
							request: {
								...request,
								actionRequired:
									request.status === "pending_approval" ? "approve_or_deny_send" : "wait_for_recipient",
							},
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}
			console.log(
				`${green("✓")} Requested contact with ${bold(peer?.handle ?? (selector.kind === "handle" ? selector.value : request.targetAgentUserId))}`,
			);
			console.log(`  ${dim(`id: ${request.id} · status: ${request.status}`)}`);
		}),
});

export default requestCommand;
