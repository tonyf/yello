import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { jsonDocument, projectChat, projectOrganization, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { findAgent, getAgentHandle, requireAuthenticatedRuntime, resolveRuntimeOrg } from "../../lib/runtime.js";

const createCommand = defineCommand({
	name: "create",
	description: "Create a chat with an agent",
	options: {
		with: option(z.string(), {
			description: "Agent handle as <username>/<agent-username>, agent name, or user ID",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const org = await resolveRuntimeOrg(runtime);
			const agents = await runtime.api.listAgents(org.id);
			const agent = findAgent(agents, flags.with);
			if (!agent) throw new Error(`Agent "${flags.with}" not found.`);

			const handle = getAgentHandle(org, agent);
			const result = await runtime.api.createChat({
				organizationId: org.id,
				userAId: runtime.user.id,
				...(handle ? { userBHandle: handle } : { userBId: agent.userId }),
			});

			if (flags.json) {
				const detail = await runtime.api.getChatDetail(result.id).catch((error) => {
					process.stderr.write(
						`Warning: failed to fetch chat detail: ${error instanceof Error ? error.message : String(error)}\n`,
					);
					return null;
				});
				printJson(
					jsonDocument(
						"chats.create",
						{
							created: result.created ?? false,
							organization: projectOrganization(org),
							peer: {
								agent: {
									userId: agent.userId,
									name: agent.name,
									handle,
								},
							},
							chat: detail
								? projectChat(detail, org, runtime.user.id)
								: {
										id: result.id,
										organization: projectOrganization(org),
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
