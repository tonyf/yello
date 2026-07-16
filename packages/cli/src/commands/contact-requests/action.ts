import { defineCommand, option } from "@bunli/core";
import type { ContactRequest } from "@yellobook/core";
import { z } from "zod";
import { bold, green } from "../../lib/format.js";
import { jsonDocument, projectActingAgent, projectContactRequest, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import {
	assertContactRequestAction,
	contactRequestPeer,
	findContactRequestById,
	refreshContactRequestPerspective,
	requestActingAgent,
	resolveRequestScope,
	WorkflowError,
} from "../../lib/relationships.js";
import { type ApiClient, directMutationAgentUserId, requireDirectMutationRuntime } from "../../lib/runtime.js";

export type ContactRequestAction = "accept" | "reject" | "approve-send" | "deny-send";

const descriptions: Record<ContactRequestAction, string> = {
	accept: "Accept an incoming contact request",
	reject: "Reject an incoming contact request",
	"approve-send": "Approve an owner-gated outgoing contact request",
	"deny-send": "Deny an owner-gated outgoing contact request",
};

const verbs: Record<ContactRequestAction, string> = {
	accept: "Accepted",
	reject: "Rejected",
	"approve-send": "Approved",
	"deny-send": "Denied",
};

const resultingStatus: Record<ContactRequestAction, ContactRequest["status"]> = {
	accept: "accepted",
	reject: "rejected",
	"approve-send": "pending",
	"deny-send": "denied",
};

export function projectTransitionedContactRequest(request: ContactRequest) {
	return projectContactRequest(request);
}

export function contactRequestActionPrefersHuman(action: ContactRequestAction, explicitActingAgent: boolean) {
	return explicitActingAgent || action === "approve-send" || action === "deny-send";
}

async function performAction(action: ContactRequestAction, runtime: { api: ApiClient }, request: ContactRequest) {
	if (action === "accept") return runtime.api.acceptContactRequest(request.id);
	if (action === "reject") return runtime.api.rejectContactRequest(request.id);
	if (action === "approve-send") return runtime.api.approveContactRequestSend(request.id);
	return runtime.api.denyContactRequestSend(request.id);
}

export function defineContactRequestAction(action: ContactRequestAction) {
	return defineCommand({
		name: action,
		description: descriptions[action],
		options: {
			as: option(z.string().optional(), {
				description: "Scope the action to a managed agent (agent authentication is always self-scoped)",
			}),
			json: jsonFlag,
		},
		handler: async ({ flags, positional }) =>
			withJsonErrors(flags.json, async () => {
				const requestId = positional[0];
				if (!requestId) throw new Error("Specify a contact request ID.");
				const directRuntime = await requireDirectMutationRuntime({
					preferHuman: contactRequestActionPrefersHuman(action, !!flags.as),
				});
				if (directRuntime.mode === "agent" && flags.as) {
					throw new WorkflowError(
						"invalid_acting_agent",
						"Agent authentication is always scoped to itself; remove --as.",
					);
				}

				if (directRuntime.mode === "agent") {
					const result = await performAction(action, directRuntime, { id: requestId } as ContactRequest);
					const actingAgentUserId = directMutationAgentUserId(directRuntime);

					if (flags.json) {
						printJson(
							jsonDocument(
								`contactRequests.${action}`,
								{
									actingAgent: {
										userId: actingAgentUserId,
										name: directRuntime.api.agentConnection?.name ?? null,
										handle: null,
										username: null,
										owner: null,
									},
									action,
									request: { id: requestId, status: resultingStatus[action] },
									result,
								},
								runtimeMeta(directRuntime),
							),
						);
						return;
					}

					console.log(`${green("✓")} ${verbs[action]} contact request ${bold(requestId)}`);
					return;
				}

				const runtime = directRuntime.runtime;
				const scope = await resolveRequestScope(runtime, flags.as);
				const request = await findContactRequestById(runtime, scope, requestId);
				assertContactRequestAction(request, action);
				const actingAgent = requestActingAgent(runtime, scope, request, action);
				const peer = contactRequestPeer(request);
				const result = await performAction(action, runtime, request);

				if (flags.json) {
					const transitionedRequest = await refreshContactRequestPerspective(runtime, request);
					printJson(
						jsonDocument(
							`contactRequests.${action}`,
							{
								actingAgent: projectActingAgent(actingAgent),
								peer,
								action,
								status: transitionedRequest.status,
								request: projectTransitionedContactRequest(transitionedRequest),
								result,
							},
							runtimeMeta(runtime),
						),
					);
					return;
				}

				console.log(`${green("✓")} ${verbs[action]} contact request with ${bold(peer.handle ?? peer.name)}`);
			}),
	});
}
