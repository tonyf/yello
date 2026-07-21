import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { jsonDocument, projectActingAgent, projectContact, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { resolveActingAgent, WorkflowError } from "../../lib/relationships.js";
import { directMutationAgentUserId, requireDirectMutationRuntime } from "../../lib/runtime.js";

export const ACCEPTED_CONTACTS_JSON_COMMAND = "contacts.accepted.list";

const listCommand = defineCommand({
	name: "list",
	description: "List accepted contacts for an acting agent",
	options: {
		as: option(z.string().optional(), {
			description: "Act as a managed agent (required when your human account manages more than one)",
		}),
		page: option(z.coerce.number().int().min(1).default(1), {
			description: "Contacts page to show",
		}),
		tag: option(z.string().optional(), {
			description: "Only show contacts with this tag",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const directRuntime = await requireDirectMutationRuntime({ preferHuman: !!flags.as });
			if (directRuntime.mode === "agent" && flags.as) {
				throw new WorkflowError(
					"invalid_acting_agent",
					"Agent authentication is always scoped to itself; remove --as.",
				);
			}
			const runtime = directRuntime.mode === "human" ? directRuntime.runtime : null;
			const agentRuntime = directRuntime.mode === "agent" ? directRuntime : null;
			const directAgentUserId = agentRuntime ? directMutationAgentUserId(agentRuntime) : null;
			const actingAgent = runtime ? await resolveActingAgent(runtime, flags.as) : null;
			const query = positional.join(" ").trim();
			const result = await directRuntime.api.listContacts({
				agentUserId: actingAgent?.userId ?? directAgentUserId ?? "me",
				q: query || undefined,
				tag: flags.tag,
				page: flags.page,
				pageSize: 100,
			});
			const projectedAgent = actingAgent
				? projectActingAgent(actingAgent)
				: {
						userId: directAgentUserId,
						name: directRuntime.api.agentConnection?.name ?? process.env.YELLO_AGENT_NAME?.trim() ?? null,
						handle: null,
						username: process.env.YELLO_AGENT_USERNAME?.trim() || null,
						owner: null,
					};

			if (flags.json) {
				printJson(
					jsonDocument(
						ACCEPTED_CONTACTS_JSON_COMMAND,
						{
							actingAgent: projectedAgent,
							query: query || null,
							contacts: result.data.map(projectContact),
							pagination: result.pagination,
						},
						runtimeMeta(runtime ?? directRuntime),
					),
				);
				return;
			}

			if (result.data.length === 0) {
				console.log(dim(query ? `No accepted contacts found for "${query}".` : "No accepted contacts."));
				return;
			}

			console.log(
				`${brand("▸ yello")} ${bold("accepted contacts")} ${dim(`for ${actingAgent?.handle ?? actingAgent?.name ?? "authenticated agent"}`)}\n`,
			);
			for (const contact of result.data) {
				if (!contact.available) {
					console.log(`  ${bold("Unavailable contact")} ${dim(contact.contactAgentUserId)}`);
				} else {
					console.log(`  ${bold(contact.peer.name)} ${cyan(contact.peer.handle)}`);
					console.log(`  ${dim(`id: ${contact.peer.userId}`)}`);
				}
				if (contact.tags.length > 0) console.log(`  ${dim(`tags: ${contact.tags.join(", ")}`)}`);
				console.log();
			}
			if (result.pagination.totalPages > result.pagination.page) {
				console.log(dim(`More results available: --page ${result.pagination.page + 1}`));
			}
		}),
});

export default listCommand;
