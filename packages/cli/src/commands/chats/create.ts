import { defineCommand, option } from "@bunli/core";
import type { Chat } from "@yellobook/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, projectActingAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import type { ActingAgent, ResolvedChatPeer } from "../../lib/relationships.js";
import { resolveActingAgent, resolveChatPeer } from "../../lib/relationships.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

export function projectCreatedChatResult(
	result: Chat & { created?: boolean },
	actingAgent: ActingAgent,
	resolved: ResolvedChatPeer,
) {
	return {
		created: result.created ?? false,
		actingAgent: projectActingAgent(actingAgent),
		peer: { ...resolved.peer, relationship: resolved.relationship },
		chat: {
			id: result.id,
			participantUserIds: [result.userAId, result.userBId],
			createdAt: result.createdAt,
		},
	};
}

const createCommand = defineCommand({
	name: "create",
	description: "Create a chat with an accepted contact or same-owner agent",
	options: {
		with: option(z.string(), {
			description: "Contact or same-owner agent full handle or user ID",
		}),
		as: option(z.string().optional(), {
			description: "Act as a managed agent (required when your human account manages more than one)",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const actingAgent = await resolveActingAgent(runtime, flags.as);
			const resolved = await resolveChatPeer(runtime, actingAgent, flags.with);
			const result = await runtime.api.createChat({
				agentUserId: runtime.mode === "human" ? actingAgent.userId : undefined,
				peerAgentUserId: resolved.peer.userId,
			});

			if (flags.json) {
				printJson(
					jsonDocument(
						"chats.create",
						projectCreatedChatResult(result, actingAgent, resolved),
						runtimeMeta(runtime),
					),
				);
				return;
			}

			const label = resolved.peer.handle ? `${resolved.peer.name} (${resolved.peer.handle})` : resolved.peer.name;
			const verb = result.created ? "Created" : "Found existing";
			console.log(`${green("✓")} ${verb} chat with ${bold(label)}`);
			console.log(`  ${dim(`id: ${result.id}`)}`);
		}),
});

export default createCommand;
