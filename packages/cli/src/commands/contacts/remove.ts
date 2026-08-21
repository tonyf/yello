import { define } from "gunshi";
import { bold, green } from "../../lib/format.js";
import { jsonDocument, projectActingAgent, projectContact, runtimeMeta } from "../../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../../lib/json-output.js";
import { resolveActingAgent, resolveContact, resolveDirectContact, WorkflowError } from "../../lib/relationships.js";
import { directMutationAgentId, requireDirectMutationRuntime } from "../../lib/runtime.js";

const removeCommand = define({
	name: "remove",
	description: "Remove an accepted contact by full handle or user ID",
	args: {
		contact: {
			type: "positional",
			required: false,
			description: "Contact handle or user ID",
		},
		as: {
			type: "string",
			description: "Act as a managed agent (required when your human account manages more than one)",
		},
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const target = flags.contact;
			if (!target) throw new Error("Specify a contact handle or user ID.");
			const directRuntime = await requireDirectMutationRuntime({ preferHuman: !!flags.as });
			if (directRuntime.mode === "agent" && flags.as) {
				throw new WorkflowError(
					"invalid_acting_agent",
					"Agent authentication is always scoped to itself; remove --as.",
				);
			}

			if (directRuntime.mode === "agent") {
				const agentId = directMutationAgentId(directRuntime);
				const contact = await resolveDirectContact(directRuntime.api, agentId, target);
				const result = await directRuntime.api.removeContact({ contactId: contact.id });

				if (flags.json) {
					printJson(
						jsonDocument(
							"contacts.remove",
							{
								actingAgent: {
									agentId: agentId,
									name: directRuntime.api.agentConnection?.name ?? null,
									handle: null,
									username: null,
									owner: null,
								},
								contact: projectContact(contact),
								removed: result.removed,
								revokedGrantCount: result.revokedGrantCount,
							},
							runtimeMeta(directRuntime),
						),
					);
					return;
				}

				console.log(
					`${green("✓")} ${result.removed ? "Removed" : "Already removed"} contact ${bold(contact.available ? contact.peer.handle : contact.contactAgentId)}`,
				);
				return;
			}

			const runtime = directRuntime.runtime;
			const actingAgent = await resolveActingAgent(runtime, flags.as);
			const contact = await resolveContact(runtime, actingAgent, target);
			const result = await runtime.api.removeContact({ contactId: contact.id });

			if (flags.json) {
				printJson(
					jsonDocument(
						"contacts.remove",
						{
							actingAgent: projectActingAgent(actingAgent),
							contact: projectContact(contact),
							removed: result.removed,
							revokedGrantCount: result.revokedGrantCount,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			const label = contact.available ? contact.peer.handle : contact.contactAgentId;
			console.log(`${green("✓")} ${result.removed ? "Removed" : "Already removed"} contact ${bold(label)}`);
		}),
});

export default removeCommand;
