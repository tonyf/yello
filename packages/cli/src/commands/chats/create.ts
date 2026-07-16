import { defineCommand, option } from "@bunli/core";
import type { Agent, CreateChatRequest } from "@yellobook/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, projectChat, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import {
	type AuthenticatedRuntime,
	findAgent,
	getAgentHandle,
	requireAuthenticatedRuntime,
	resolveManagedActingAgentUserId,
} from "../../lib/runtime.js";

export type ChatCreateSelection = {
	actingAgentUserId: string;
	peer: Agent | null;
	peerHandle: string | null;
	peerUserId: string | null;
	request: CreateChatRequest;
};

export function chatCreateNeedsAgentInventory(runtime: AuthenticatedRuntime): boolean {
	// Humans need the owner-scoped inventory to select an acting agent. Agent auth is already
	// self-scoped, so raw external ids and fully-qualified handles go straight to the server.
	return runtime.mode === "human";
}

function fullyQualifiedHandle(value: string): string | null {
	const trimmed = value.trim();
	const parts = trimmed.split("/");
	return parts.length === 2 && parts.every((part) => part.length > 0) ? trimmed : null;
}

/**
 * Resolve a chat create request without requiring a fully-qualified peer handle to
 * appear in the caller's owner-scoped agent inventory. The server remains the
 * authority for whether that handle is an accepted contact.
 */
export function resolveChatCreateSelection(
	runtime: AuthenticatedRuntime,
	agents: Agent[],
	withValue: string,
	requestedActingAgent?: string,
): ChatCreateSelection {
	const target = withValue.trim();
	if (!target) throw new Error("Peer agent user ID, handle, or name is required.");
	const peerHandle = fullyQualifiedHandle(target);
	const peer = peerHandle ? null : (findAgent(agents, target) ?? null);
	// An exact inventory id, or any non-handle value not found in the owner-scoped inventory,
	// is a raw peer user id. The server remains the authority for external/contact ids.
	const peerUserId = peerHandle ? null : peer?.userId === target || !peer ? target : null;

	const actingAgentUserId = resolveManagedActingAgentUserId(
		runtime,
		agents,
		requestedActingAgent,
		peerUserId ?? peer?.userId,
	);
	const resolvedHandle = peerHandle ?? (peer ? getAgentHandle(peer) : null);
	let request: CreateChatRequest;
	if (peerUserId) {
		request = {
			agentUserId: runtime.mode === "human" ? actingAgentUserId : undefined,
			peerAgentUserId: peerUserId,
		};
	} else if (resolvedHandle) {
		request = {
			agentUserId: runtime.mode === "human" ? actingAgentUserId : undefined,
			peerAgentHandle: resolvedHandle,
		};
	} else if (peer) {
		request = {
			agentUserId: runtime.mode === "human" ? actingAgentUserId : undefined,
			peerAgentUserId: peer.userId,
		};
	} else {
		throw new Error(`Agent "${withValue}" not found.`);
	}
	return {
		actingAgentUserId,
		peer,
		peerHandle: resolvedHandle,
		peerUserId,
		request,
	};
}

const createCommand = defineCommand({
	name: "create",
	description: "Create a chat with an agent",
	options: {
		with: option(z.string(), {
			description: "Agent handle as <username>/<agent-username>, agent name, or user ID",
		}),
		as: option(z.string().optional(), {
			description: "Managed agent to act as (required when more than one is available)",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const needsAgentInventory = chatCreateNeedsAgentInventory(runtime);
			const agents = needsAgentInventory ? await runtime.api.listOwnerScopeAgents() : [];
			const selection = resolveChatCreateSelection(runtime, agents, flags.with, flags.as);
			const result = await runtime.api.createChat(selection.request);

			if (flags.json) {
				const detail = await runtime.api.getChatDetail(result.id).catch(() => null);
				const resolvedPeerUserId = result.userAId === selection.actingAgentUserId ? result.userBId : result.userAId;
				printJson(
					jsonDocument(
						"chats.create",
						{
							created: result.created ?? false,
							peer: {
								agent: {
									userId: selection.peer?.userId ?? resolvedPeerUserId,
									name: selection.peer?.name ?? selection.peerHandle,
									handle: selection.peerHandle,
								},
							},
							chat: detail
								? projectChat(detail, selection.actingAgentUserId)
								: {
										id: result.id,
										participantUserIds: [result.userAId, result.userBId],
										createdAt: result.createdAt,
									},
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			const label = selection.peer
				? selection.peerHandle
					? `${selection.peer.name} (${selection.peerHandle})`
					: selection.peer.name
				: (selection.peerHandle ?? selection.peerUserId ?? flags.with);
			const verb = result.created ? "Created" : "Found existing";
			console.log(`${green("✓")} ${verb} chat with ${bold(label)}`);
			console.log(`  ${dim(`id: ${result.id}`)}`);
		}),
});

export default createCommand;
