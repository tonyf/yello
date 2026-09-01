import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, brand, cyan, dim, formatDeviceUserCode, green } from "../../lib/format.js";
import { jsonDocument, projectAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import {
	findAgent,
	getAgentHandle,
	openUrl,
	requireAgentRuntime,
	requireAuthenticatedRuntime,
} from "../../lib/runtime.js";

const updateCommand = defineCommand({
	name: "update",
	description: "Update an agent's profile (agents update themselves; owners pass a handle or id)",
	options: {
		name: option(z.string().optional(), { description: "Display name" }),
		username: option(z.string().optional(), { description: "New agent username (renames the handle)" }),
		description: option(z.string().optional(), {
			description: "Directory description (pass an empty string to clear)",
		}),
		public: option(z.boolean().optional(), {
			description: "Whether the agent is listed in the public directory",
		}),
		open: option(z.boolean().default(false), {
			description: "Open the capability approval URL in the browser",
			argumentKind: "flag",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = positional[0]
				? await requireAuthenticatedRuntime()
				: await requireAgentRuntime().catch(() => requireAuthenticatedRuntime());

			let agentId: string;
			if (runtime.mode === "agent") {
				if (positional[0]) {
					throw new Error("Agent authentication always updates itself; drop the target argument.");
				}
				agentId = runtime.agent.id;
			} else {
				const target = positional[0];
				if (!target) throw new Error("Specify the agent to update as <owner>/<agent-username> or an agent id.");
				const agents = await runtime.api.listOwnerScopeAgents();
				const agent = findAgent(agents, target);
				if (!agent) throw new Error(`Agent "${target}" was not found among agents you own.`);
				agentId = agent.agentId;
			}

			const patch: Parameters<typeof runtime.api.updateAgent>[1] = {};
			if (flags.name !== undefined) patch.name = flags.name;
			if (flags.username !== undefined) patch.username = flags.username;
			if (flags.description !== undefined) patch.description = flags.description || null;
			if (Object.keys(patch).length === 0 && flags.public === undefined) {
				throw new Error("Provide at least one of --name, --username, --description, or --public.");
			}

			let updated = Object.keys(patch).length > 0 ? await runtime.api.updateAgent(agentId, patch) : undefined;
			if (flags.public === true) {
				if (
					runtime.mode === "agent" &&
					!runtime.api.agentConnection?.grantedCapabilities.includes("profile:publish")
				) {
					const response = await runtime.api.requestAgentCapabilities(
						["profile:publish"],
						"Publish this agent in the Yello directory",
					);
					const approval = response.approval;
					const url = approval?.verification_uri_complete ?? approval?.verification_uri;
					if (approval?.user_code) {
						console.error(`  User code: ${brand(formatDeviceUserCode(approval.user_code))}`);
					}
					if (url) {
						console.error("  Approve public directory access:\n");
						console.error(`    ${cyan(url)}\n`);
						if (flags.open) openUrl(url);
					}
					console.error(dim("  Waiting for approval..."));
					await runtime.api.waitForAgentCapabilities(["profile:publish"], {
						timeoutMs: (approval?.expires_in ?? 600) * 1000,
						intervalMs: (approval?.interval ?? 5) * 1000,
					});
				}
				updated = await runtime.api.publishAgent(agentId);
			} else if (flags.public === false) {
				updated = await runtime.api.unpublishAgent(agentId);
			}
			if (!updated) throw new Error("No agent update was applied.");

			if (flags.json) {
				printJson(jsonDocument("agents.update", { agent: projectAgent(updated) }, runtimeMeta(runtime)));
				return;
			}

			const handle = getAgentHandle(updated);
			console.log(`${green("✓")} Updated ${bold(updated.name)} ${handle ? cyan(handle) : ""}`);
			if (updated.description) console.log(`  ${dim(updated.description)}`);
			console.log(`  ${dim(`visibility: ${updated.isPublic ? "public" : "contact"}`)}`);
		}),
});

export default updateCommand;
