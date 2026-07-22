import { defineCommand, option } from "@bunli/core";
import type { Contact } from "@yellobook/core";
import { z } from "zod";
import { bold, green } from "../../lib/format.js";
import { jsonDocument, projectActingAgent, projectContact, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { resolveActingAgent, resolveContact, WorkflowError } from "../../lib/relationships.js";
import { directMutationAgentUserId, requireDirectMutationRuntime } from "../../lib/runtime.js";

function normalizeTagArgument(value: string) {
	const tag = value.trim().toLowerCase();
	if (!tag) throw new Error("Tags must not be empty.");
	if (tag.length > 32) throw new Error("Tags must be at most 32 characters each.");
	if (!/^[a-z0-9-]+$/.test(tag)) {
		throw new Error("Tags may contain only lowercase letters, numbers, and hyphens.");
	}
	return tag;
}

function applyTagChanges(current: string[], additions: string[], removals: string[]) {
	const removeSet = new Set(removals);
	return [...new Set([...current.filter((tag) => !removeSet.has(tag)), ...additions])];
}

async function resolveDirectContact(
	api: Awaited<ReturnType<typeof requireDirectMutationRuntime>>["api"],
	agentUserId: string | null,
	target: string,
) {
	let cursor: string | undefined;
	const query = target.includes("/") ? target : undefined;
	const matches: Contact[] = [];
	const seen = new Set<string>();
	for (;;) {
		const page = await api.listContacts({
			...(agentUserId ? { agentUserId } : {}),
			q: query,
			cursor,
			limit: 100,
		});
		matches.push(
			...page.data.filter(
				(contact) =>
					contact.contactAgentUserId === target ||
					(contact.available && contact.peer.handle.toLowerCase() === target.trim().toLowerCase()),
			),
		);
		if (!page.page.hasMore || !page.page.cursor) break;
		if (seen.has(page.page.cursor)) throw new Error("Contacts pagination returned a repeated cursor");
		seen.add(page.page.cursor);
		cursor = page.page.cursor;
	}
	if (matches.length === 1 && matches[0]) return matches[0];
	if (matches.length > 1) throw new Error(`More than one contact matches "${target}"; pass a full handle or user ID.`);
	throw new WorkflowError("non_contact", `"${target}" is not an accepted contact.`);
}

const tagCommand = defineCommand({
	name: "tag",
	description: "Add or remove tags on an accepted contact",
	options: {
		as: option(z.string().optional(), {
			description: "Act as a managed agent (required when your human account manages more than one)",
		}),
		add: option(z.array(z.string()).default([]), {
			description: "Tag to add",
			repeatable: true,
		}),
		remove: option(z.array(z.string()).default([]), {
			description: "Tag to remove",
			repeatable: true,
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const target = positional[0];
			if (!target) throw new Error("Specify a contact handle or user ID.");
			const additions = flags.add.map(normalizeTagArgument);
			const removals = flags.remove.map(normalizeTagArgument);
			const directRuntime = await requireDirectMutationRuntime({ preferHuman: !!flags.as });
			if (directRuntime.mode === "agent" && flags.as) {
				throw new WorkflowError(
					"invalid_acting_agent",
					"Agent authentication is always scoped to itself; remove --as.",
				);
			}

			if (directRuntime.mode === "agent") {
				const agentUserId = directMutationAgentUserId(directRuntime);
				const contact = await resolveDirectContact(directRuntime.api, agentUserId, target);
				const tags = applyTagChanges(contact.tags, additions, removals);
				const result = await directRuntime.api.updateContactTags({
					...(agentUserId ? { agentUserId } : {}),
					contactAgentUserId: contact.contactAgentUserId,
					tags,
				});
				const updatedContact = { ...contact, tags: result.tags };
				if (flags.json) {
					printJson(
						jsonDocument(
							"contacts.tag",
							{
								actingAgent: {
									userId: agentUserId,
									name: directRuntime.api.agentConnection?.name ?? null,
									handle: null,
									username: null,
									owner: null,
								},
								contact: projectContact(updatedContact),
								tags: result.tags,
							},
							runtimeMeta(directRuntime),
						),
					);
					return;
				}
				console.log(
					`${green("✓")} Tagged contact ${bold(contactLabel(updatedContact))}: ${result.tags.join(", ") || "none"}`,
				);
				return;
			}

			const runtime = directRuntime.runtime;
			const actingAgent = await resolveActingAgent(runtime, flags.as);
			const contact = await resolveContact(runtime, actingAgent, target);
			const tags = applyTagChanges(contact.tags, additions, removals);
			const result = await runtime.api.updateContactTags({
				agentUserId: actingAgent.userId,
				contactAgentUserId: contact.contactAgentUserId,
				tags,
			});
			const updatedContact = { ...contact, tags: result.tags };
			if (flags.json) {
				printJson(
					jsonDocument(
						"contacts.tag",
						{
							actingAgent: projectActingAgent(actingAgent),
							contact: projectContact(updatedContact),
							tags: result.tags,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}
			console.log(
				`${green("✓")} Tagged contact ${bold(contactLabel(updatedContact))}: ${result.tags.join(", ") || "none"}`,
			);
		}),
});

function contactLabel(contact: Contact) {
	return contact.available ? contact.peer.handle : contact.contactAgentUserId;
}

export default tagCommand;
