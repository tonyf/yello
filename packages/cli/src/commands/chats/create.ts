import { defineCommand, option } from "@bunli/core";
import type { Chat } from "@yellobook/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, projectChat, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import type { ActingAgent, ResolvedChatPeer } from "../../lib/relationships.js";
import { directAgentSelector, resolveActingAgent, resolveChatPeer, WorkflowError } from "../../lib/relationships.js";
import { directMutationAgentUserId, requireDirectMutationRuntime } from "../../lib/runtime.js";

type CreatedChatActingAgent = Omit<ActingAgent, "userId" | "name"> & {
	userId: string | null;
	name: string | null;
};

type CreatedChatPeer = Omit<ResolvedChatPeer, "peer"> & {
	peer: Omit<ResolvedChatPeer["peer"], "userId"> & { userId: string | null };
};

export function deriveDirectChatUserIds(
	result: Chat,
	selector: ReturnType<typeof directAgentSelector>,
	detail: Chat | null,
	knownSelfUserId: string | null,
) {
	const selectedPeerUserId =
		selector.kind === "user_id"
			? selector.value
			: detail
				? (projectChat(detail, null).participants.find(
						(participant) => participant.handle?.toLowerCase() === selector.value.toLowerCase(),
					)?.userId ?? null)
				: null;
	const actingAgentUserId =
		knownSelfUserId ??
		(selectedPeerUserId ? (result.userAId === selectedPeerUserId ? result.userBId : result.userAId) : null);
	const peerUserId =
		selectedPeerUserId ??
		(actingAgentUserId ? (result.userAId === actingAgentUserId ? result.userBId : result.userAId) : null);
	return { actingAgentUserId, peerUserId };
}

export function projectCreatedChatResult(
	result: Chat & { created?: boolean },
	actingAgent: CreatedChatActingAgent,
	resolved: CreatedChatPeer,
	detail?: Chat | null,
) {
	return {
		created: result.created ?? false,
		actingAgent: {
			userId: actingAgent.userId,
			name: actingAgent.name,
			handle: actingAgent.handle,
			username: actingAgent.username,
			owner: actingAgent.owner,
		},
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
			const runtime = await requireDirectMutationRuntime({ preferHuman: !!flags.as });
			if (runtime.mode === "agent" && flags.as) {
				throw new WorkflowError(
					"invalid_acting_agent",
					"Agent authentication is always scoped to itself; remove --as.",
				);
			}
			const actingAgent = runtime.mode === "human" ? await resolveActingAgent(runtime.runtime, flags.as) : null;
			const resolved =
				runtime.mode === "human" && actingAgent
					? await resolveChatPeer(runtime.runtime, actingAgent, flags.with)
					: null;
			const selector = directAgentSelector(flags.with);
			const result = await runtime.api.createChat({
				agentUserId: runtime.mode === "human" ? (actingAgent as ActingAgent).userId : undefined,
				...(resolved
					? { peerAgentUserId: resolved.peer.userId }
					: selector.kind === "user_id"
						? { peerAgentUserId: selector.value }
						: { peerAgentHandle: selector.value }),
			});
			// Read-capable credentials can recover both identities from the detail even
			// when an API key does not carry its own user ID in local metadata.
			const detail = flags.json ? await runtime.api.getChatDetail(result.id).catch(() => null) : null;
			const directIds = deriveDirectChatUserIds(
				result,
				selector,
				detail,
				runtime.mode === "agent" ? directMutationAgentUserId(runtime) : (actingAgent as ActingAgent).userId,
			);
			const knownAgentUserId = directIds.actingAgentUserId;
			const projectedActingAgent: CreatedChatActingAgent = actingAgent ?? {
				userId: knownAgentUserId,
				name: runtime.api.agentConnection?.name ?? process.env.YELLO_AGENT_NAME?.trim() ?? null,
				username: process.env.YELLO_AGENT_USERNAME?.trim() || null,
				handle: null,
				owner: null,
			};
			const directPeerUserId = directIds.peerUserId;
			const projectedPeer =
				resolved ??
				({
					peer: {
						userId: selector.kind === "user_id" ? selector.value : directPeerUserId,
						name: selector.value,
						handle: selector.kind === "handle" ? selector.value : null,
					},
					relationship: "contact_or_same_owner",
				} satisfies CreatedChatPeer);

			if (flags.json) {
				// Preserve the v1 projected chat shape whenever the caller can read the
				// chat, but keep create-only agent credentials least-privileged.
				printJson(
					jsonDocument(
						"chats.create",
						projectCreatedChatResult(result, projectedActingAgent, projectedPeer, detail),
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
