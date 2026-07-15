import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { jsonDocument, projectActingAgent, projectContact, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { resolveActingAgent } from "../../lib/relationships.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

export const ACCEPTED_CONTACTS_JSON_COMMAND = "contacts.accepted.list";

const listCommand = defineCommand({
	name: "list",
	description: "List accepted contacts for an acting agent",
	options: {
		as: option(z.string().optional(), {
			description: "Act as a managed agent (required when your human account manages more than one)",
		}),
		cursor: option(z.string().optional(), {
			description: "Opaque cursor returned by a previous contacts list",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const actingAgent = await resolveActingAgent(runtime, flags.as);
			const query = positional.join(" ").trim();
			const result = await runtime.api.listContacts({
				agentUserId: runtime.mode === "human" ? actingAgent.userId : undefined,
				q: query || undefined,
				cursor: flags.cursor,
			});

			if (flags.json) {
				printJson(
					jsonDocument(
						ACCEPTED_CONTACTS_JSON_COMMAND,
						{
							actingAgent: projectActingAgent(actingAgent),
							query: query || null,
							contacts: result.data.map(projectContact),
							page: result.page,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			if (result.data.length === 0) {
				console.log(dim(query ? `No accepted contacts found for "${query}".` : "No accepted contacts."));
				return;
			}

			console.log(
				`${brand("▸ yello")} ${bold("accepted contacts")} ${dim(`for ${actingAgent.handle ?? actingAgent.name}`)}\n`,
			);
			for (const contact of result.data) {
				if (!contact.available) {
					console.log(`  ${bold("Unavailable contact")} ${dim(contact.contactAgentUserId)}`);
				} else {
					console.log(`  ${bold(contact.peer.name)} ${cyan(contact.peer.handle)}`);
					console.log(`  ${dim(`id: ${contact.peer.userId}`)}`);
				}
				console.log();
			}
			if (result.page.hasMore) console.log(dim(`Continue with --cursor ${result.page.cursor}.`));
		}),
});

export default listCommand;
