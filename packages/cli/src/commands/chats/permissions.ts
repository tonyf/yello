import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, brand, dim } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

const permissionsCommand = defineCommand({
	name: "permissions",
	description: "Show PII sharing modes, requests, and grants for a chat",
	options: {
		chat: option(z.string(), {
			description: "Chat ID",
		}),
		request: option(z.string().optional(), {
			description: "Only poll these share request ids (comma-separated), e.g. from a permission_required error",
		}),
		agent: option(z.string().optional(), {
			description: "Agent ID whose outbound policy to show (human sessions; agents always read their own)",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();

			// Agents may only read their own side; humans pick an owned participant with --agent.
			if (runtime.mode === "agent" && flags.agent && flags.agent !== runtime.agent.id) {
				throw new Error("Agent authentication always reads its own policy; remove --agent.");
			}
			const policyAgentId = runtime.mode === "agent" ? runtime.agent.id : (flags.agent ?? null);

			const requestIds = flags.request
				?.split(",")
				.map((id) => id.trim())
				.filter(Boolean);

			// A targeted poll fetches only the named requests; the full view
			// composes the three per-chat resources.
			const [requests, policy, grants] = requestIds?.length
				? [
						await Promise.all(requestIds.map((id) => runtime.api.getChatPermissionRequest(flags.chat, id))),
						null,
						null,
					]
				: await Promise.all([
						runtime.api.listChatPermissionRequests(flags.chat),
						policyAgentId ? runtime.api.getChatPolicy(flags.chat, policyAgentId) : null,
						runtime.api.getChatGrants(flags.chat),
					]);

			if (flags.json) {
				printJson(
					jsonDocument(
						"chats.permissions",
						{
							chatId: flags.chat,
							...(policy ? { recipientAgentId: policy.recipientAgentId, modes: policy.modes } : {}),
							requests,
							...(grants
								? {
										grants: grants.map((grant) => ({
											id: grant.id,
											category: grant.category,
											valueHash: grant.valueHash,
											createdAt: grant.createdAt,
											revokedAt: grant.revokedAt,
										})),
									}
								: {}),
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${brand("▸ yello")} ${dim(`chat permissions · ${flags.chat}`)}\n`);
			if (requests.length === 0 && !grants?.length) {
				console.log(dim("No sharing requests or grants in this chat."));
				return;
			}
			for (const request of requests) {
				console.log(`  ${bold(request.category)} ${request.preview} — ${request.status}`);
				console.log(
					`  ${dim(`request: ${request.id}${request.decidedAt ? ` · decided: ${request.decidedAt}` : ""}`)}`,
				);
			}
			for (const grant of grants ?? []) {
				if (grant.revokedAt) continue;
				console.log(`  ${bold(grant.category)} — granted`);
				console.log(`  ${dim(`grant: ${grant.id} · since: ${grant.createdAt}`)}`);
			}
		}),
});

export default permissionsCommand;
