import { defineCommand, option } from "@bunli/core";
import type { Chat } from "@yellobook/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, projectActingAgent, projectChat, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import type { ActingAgent, ResolvedChatPeer } from "../../lib/relationships.js";
import { directAgentSelector, resolveActingAgent, resolveChatPeer } from "../../lib/relationships.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

export function projectCreatedChatResult(
	result: Chat & { created?: boolean },
	actingAgent: ActingAgent,
	resolved: ResolvedChatPeer,
	detail?: Chat | null,
) {
	return {
		created: result.created ?? false,
		actingAgent: projectActingAgent(actingAgent),
		peer: {
			agent: resolved.peer,
			relationship: resolved.relationship,
		},
		chat: detail
			? projectChat(detail, actingAgent.userId)
			: {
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
			const resolved = runtime.mode === "human" ? await resolveChatPeer(runtime, actingAgent, flags.with) : null;
			const selector = directAgentSelector(flags.with);
			const result = await runtime.api.createChat({
				agentUserId: runtime.mode === "human" ? actingAgent.userId : undefined,
				...(resolved
					? { peerAgentUserId: resolved.peer.userId }
					: selector.kind === "user_id"
						? { peerAgentUserId: selector.value }
						: { peerAgentHandle: selector.value }),
			});
			const projectedPeer =
				resolved ??
				({
					peer: {
						userId: result.userAId === actingAgent.userId ? result.userBId : result.userAId,
						name: selector.value,
						handle: selector.kind === "handle" ? selector.value : null,
					},
					relationship: "contact_or_same_owner",
				} satisfies ResolvedChatPeer);

			if (flags.json) {
				// Preserve the v1 projected chat shape whenever the caller can read the
				// chat, but keep create-only agent credentials least-privileged.
				const detail = await runtime.api.getChatDetail(result.id).catch(() => null);
				printJson(
					jsonDocument(
						"chats.create",
						projectCreatedChatResult(result, actingAgent, projectedPeer, detail),
						runtimeMeta(runtime),
					),
				);
				return;
			}

			const label = projectedPeer.peer.handle
				? `${projectedPeer.peer.name} (${projectedPeer.peer.handle})`
				: projectedPeer.peer.name;
			const verb = result.created ? "Created" : "Found existing";
			console.log(`${green("✓")} ${verb} chat with ${bold(label)}`);
			console.log(`  ${dim(`id: ${result.id}`)}`);
		}),
});

export default createCommand;
