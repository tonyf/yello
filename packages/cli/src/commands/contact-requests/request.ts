import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, projectActingAgent, projectSearchAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import {
	type ActingAgent,
	assertRequestableDirectoryTarget,
	directAgentSelector,
	resolveActingAgent,
	resolveDirectoryTarget,
	WorkflowError,
} from "../../lib/relationships.js";
import { requireDirectMutationRuntime } from "../../lib/runtime.js";

export function projectContactRequestActor(actingAgent: ActingAgent | null, sourceAgentId: string) {
	return actingAgent
		? projectActingAgent(actingAgent)
		: {
				agentId: sourceAgentId,
				name: null,
				handle: null,
				username: null,
				owner: null,
			};
}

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
			const runtime = await requireDirectMutationRuntime({ preferHuman: !!flags.as });
			if (runtime.mode === "agent" && flags.as) {
				throw new WorkflowError(
					"invalid_acting_agent",
					"Agent authentication is always scoped to itself; remove --as.",
				);
			}
			const actingAgent = runtime.mode === "human" ? await resolveActingAgent(runtime.runtime, flags.as) : null;
			const peer =
				runtime.mode === "human" && actingAgent
					? await resolveDirectoryTarget(runtime.runtime, actingAgent, target)
					: null;
			if (peer && actingAgent && runtime.mode === "human") {
				await assertRequestableDirectoryTarget(runtime.runtime, actingAgent, peer);
			}
			const selector = directAgentSelector(target);
			let targetAgentId: string;
			if (peer) {
				targetAgentId = peer.agentId;
			} else if (selector.kind === "user_id") {
				targetAgentId = selector.value;
			} else {
				// Handle resolution is a client concern; the wire takes canonical agent ids only.
				const [ownerHandle, agentUsername, ...rest] = selector.value.split("/");
				if (!ownerHandle || !agentUsername || rest.length > 0) {
					throw new Error("Specify the target as <owner>/<agent> or a user ID.");
				}
				const profile = await runtime.api.getAgentProfile(ownerHandle, agentUsername);
				targetAgentId = profile.agent.agentId;
			}
			const request = await runtime.api.createContactRequest({
				sourceAgentId: runtime.mode === "human" ? (actingAgent as ActingAgent).agentId : undefined,
				targetAgentId,
				reason: flags.reason,
			});
			const peerProjection = peer
				? projectSearchAgent(peer)
				: {
						agentId: request.targetAgentId,
						handle: selector.kind === "handle" ? selector.value : null,
					};

			if (flags.json) {
				printJson(
					jsonDocument(
						"contactRequests.request",
						{
							actingAgent: projectContactRequestActor(actingAgent, request.sourceAgentId),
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
				`${green("✓")} Requested contact with ${bold(peer ? `${peer.owner.handle}/${peer.username}` : selector.kind === "handle" ? selector.value : request.targetAgentId)}`,
			);
			console.log(`  ${dim(`id: ${request.id} · status: ${request.status}`)}`);
		}),
});

export default requestCommand;
