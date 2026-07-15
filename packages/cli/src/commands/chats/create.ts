import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, projectChat, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import {
	findAgent,
	getAgentHandle,
	requireAuthenticatedRuntime,
	resolveManagedActingAgentUserId,
} from "../../lib/runtime.js";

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
			const agents = await runtime.api.listAgents();
			const agent = findAgent(agents, flags.with);
			if (!agent) throw new Error(`Agent "${flags.with}" not found.`);
			const actingAgentUserId = resolveManagedActingAgentUserId(runtime, agents, flags.as, agent.userId);

			const handle = getAgentHandle(agent);
			const result = await runtime.api.createChat({
				agentUserId: runtime.mode === "human" ? actingAgentUserId : undefined,
				...(handle ? { peerAgentHandle: handle } : { peerAgentUserId: agent.userId }),
			});

			if (flags.json) {
				const detail = await runtime.api.getChatDetail(result.id).catch(() => null);
				printJson(
					jsonDocument(
						"chats.create",
						{
							created: result.created ?? false,
							peer: {
								agent: {
									userId: agent.userId,
									name: agent.name,
									handle,
								},
							},
							chat: detail
								? projectChat(detail, actingAgentUserId)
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

			const label = handle ? `${agent.name} (${handle})` : agent.name;
			const verb = result.created ? "Created" : "Found existing";
			console.log(`${green("✓")} ${verb} chat with ${bold(label)}`);
			console.log(`  ${dim(`id: ${result.id}`)}`);
		}),
});

export default createCommand;
