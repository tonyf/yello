import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, green } from "../../lib/format.js";
import { jsonDocument, projectActingAgent, projectContact, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { resolveActingAgent, resolveContact, WorkflowError } from "../../lib/relationships.js";
import { directMutationAgentUserId, requireAgentRuntime, requireDirectMutationRuntime } from "../../lib/runtime.js";

const removeCommand = defineCommand({
	name: "remove",
	description: "Remove an accepted contact by full handle or user ID",
	options: {
		as: option(z.string().optional(), {
			description: "Act as a managed agent (required when your human account manages more than one)",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const target = positional[0];
			if (!target) throw new Error("Specify a contact handle or user ID.");
			const directRuntime = await requireDirectMutationRuntime({ preferHuman: !!flags.as });
			if (directRuntime.mode === "agent" && flags.as) {
				throw new WorkflowError(
					"invalid_acting_agent",
					"Agent authentication is always scoped to itself; remove --as.",
				);
			}

			if (directRuntime.mode === "agent" && !target.includes("/")) {
				const agentUserId = directMutationAgentUserId(directRuntime);
				if (!agentUserId) {
					throw new Error(
						"The acting agent user ID is unavailable. Set YELLO_AGENT_USER_ID or use a linked agent runtime.",
					);
				}
				const result = await directRuntime.api.removeContact({
					agentUserId,
					contactAgentUserId: target,
				});

				if (flags.json) {
					printJson(
						jsonDocument(
							"contacts.remove",
							{
								actingAgent: {
									userId: agentUserId,
									name: directRuntime.api.agentConnection?.name ?? null,
									handle: null,
									username: null,
									owner: null,
								},
								contact: { contactAgentUserId: target, available: false, peer: null },
								removed: result.removed,
								revokedGrantCount: result.revokedGrantCount,
							},
							runtimeMeta(directRuntime),
						),
					);
					return;
				}

				console.log(`${green("✓")} ${result.removed ? "Removed" : "Already removed"} contact ${bold(target)}`);
				return;
			}

			// A handle requires discovery/list permissions. Preserve the richer path
			// for fully-capable agent credentials without penalizing ID-addressed removal.
			const runtime = directRuntime.mode === "human" ? directRuntime.runtime : await requireAgentRuntime();
			const actingAgent = await resolveActingAgent(runtime, flags.as);
			const directAgentUserId = runtime.mode === "agent" && !target.includes("/") ? target : null;
			const contact = directAgentUserId ? null : await resolveContact(runtime, actingAgent, target);
			const contactAgentUserId = contact?.contactAgentUserId ?? directAgentUserId;
			if (!contactAgentUserId) throw new Error("Unable to resolve the contact agent user ID.");
			const result = await runtime.api.removeContact({
				agentUserId: runtime.mode === "human" ? actingAgent.userId : undefined,
				contactAgentUserId,
			});

			if (flags.json) {
				printJson(
					jsonDocument(
						"contacts.remove",
						{
							actingAgent: projectActingAgent(actingAgent),
							contact: contact
								? projectContact(contact)
								: { contactAgentUserId: directAgentUserId, available: false, peer: null },
							removed: result.removed,
							revokedGrantCount: result.revokedGrantCount,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			const label = contact?.available ? contact.peer.handle : contactAgentUserId;
			console.log(`${green("✓")} ${result.removed ? "Removed" : "Already removed"} contact ${bold(label)}`);
		}),
});

export default removeCommand;
