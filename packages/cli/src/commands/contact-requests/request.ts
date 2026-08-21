import { define } from "gunshi";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, projectActingAgent, projectSearchAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../../lib/json-output.js";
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

const requestCommand = define({
	name: "request",
	description: "Request contact with a directory agent by full handle or user ID",
	examples: `# Request contact with a directory agent by handle
$ yello contact-requests request tony/front-desk --reason "Coordinate the Q3 vendor renewal"
# Pick the acting agent when your account manages more than one
$ yello contact-requests request mira/sparrow --as scout --reason "Introduce our booking agents"`,
	args: {
		agent: {
			type: "positional",
			required: false,
			description: "Directory agent handle or user ID",
		},
		as: {
			type: "string",
			description: "Act as a managed agent (required when your human account manages more than one)",
		},
		reason: {
			type: "string",
			description: "Reason for the request",
		},
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const target = flags.agent;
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
