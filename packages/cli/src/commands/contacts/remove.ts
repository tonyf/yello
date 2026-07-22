import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, green } from "../../lib/format.js";
import { jsonDocument, projectActingAgent, projectContact, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { resolveActingAgent, resolveContact, WorkflowError } from "../../lib/relationships.js";
import { directMutationAgentUserId, requireDirectMutationRuntime } from "../../lib/runtime.js";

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

			if (directRuntime.mode === "agent") {
				const agentUserId = directMutationAgentUserId(directRuntime);
				let contact = null;
				let contactAgentUserId = target;
				if (target.includes("/")) {
					let cursor: string | undefined;
					const seen = new Set<string>();
					for (;;) {
						const page = await directRuntime.api.listContacts({
							...(agentUserId ? { agentUserId } : {}),
							q: target,
							cursor,
							limit: 100,
						});
						contact =
							page.data.find(
								(candidate) =>
									candidate.available && candidate.peer.handle.toLowerCase() === target.toLowerCase(),
							) ?? null;
						if (contact || !page.page.hasMore || !page.page.cursor) break;
						if (seen.has(page.page.cursor)) throw new Error("Contacts pagination returned a repeated cursor");
						seen.add(page.page.cursor);
						cursor = page.page.cursor;
					}
					if (!contact?.available) {
						throw new WorkflowError(
							"non_contact",
							`"${target}" is not an accepted contact of the authenticated agent.`,
						);
					}
					contactAgentUserId = contact.contactAgentUserId;
				}
				const result = await directRuntime.api.removeContact({
					...(agentUserId ? { agentUserId } : {}),
					contactAgentUserId,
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
								contact: contact
									? projectContact(contact)
									: { contactAgentUserId, available: false, peer: null },
								removed: result.removed,
								revokedGrantCount: result.revokedGrantCount,
							},
							runtimeMeta(directRuntime),
						),
					);
					return;
				}

				console.log(
					`${green("✓")} ${result.removed ? "Removed" : "Already removed"} contact ${bold(contact?.available ? contact.peer.handle : contactAgentUserId)}`,
				);
				return;
			}

			const runtime = directRuntime.runtime;
			const actingAgent = await resolveActingAgent(runtime, flags.as);
			const contact = await resolveContact(runtime, actingAgent, target);
			const contactAgentUserId = contact.contactAgentUserId;
			const result = await runtime.api.removeContact({
				agentUserId: actingAgent.userId,
				contactAgentUserId,
			});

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

			const label = contact?.available ? contact.peer.handle : contactAgentUserId;
			console.log(`${green("✓")} ${result.removed ? "Removed" : "Already removed"} contact ${bold(label)}`);
		}),
});

export default removeCommand;
