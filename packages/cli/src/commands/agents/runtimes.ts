import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, brand, dim, green } from "../../lib/format.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { findAgent, requireAuthenticatedRuntime, resolveRuntimeOrg } from "../../lib/runtime.js";

function formatDate(value: string | null) {
	return value ? new Date(value).toLocaleDateString() : "";
}

const runtimesCommand = defineCommand({
	name: "runtimes",
	description: "List runtime links for an agent, or revoke one with `runtimes revoke <runtime-link-id>`",
	options: {
		org: option(z.string().optional(), {
			description: "Target organization by name, slug, or id",
		}),
		yes: option(z.boolean().default(false), {
			description: "Skip the confirmation prompt when revoking",
			argumentKind: "flag",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional, prompt }) =>
		withJsonErrors(flags.json, async () => {
			if (positional[0] === "revoke") {
				const runtimeLinkId = positional[1];
				if (!runtimeLinkId) throw new Error("Specify a runtime link ID.");

				if (!flags.yes) {
					const confirmed = await prompt.confirm(`Revoke agent runtime ${runtimeLinkId}?`, { default: false });
					if (!confirmed) {
						console.log(dim("Cancelled."));
						return;
					}
				}

				const runtime = await requireAuthenticatedRuntime();
				await runtime.api.revokeAgentRuntime(runtimeLinkId);
				console.log(`${green("✓")} Revoked agent runtime ${bold(runtimeLinkId)}`);
				return;
			}

			const agentQuery = positional[0];
			if (!agentQuery)
				throw new Error("Specify an agent handle as org-slug/agent-username, agent name, or user ID.");

			const runtime = await requireAuthenticatedRuntime();
			const org = await resolveRuntimeOrg(runtime, flags.org);
			const agents = await runtime.api.listAgents(org.id);
			const agent = findAgent(agents, agentQuery);
			if (!agent) throw new Error(`Agent "${agentQuery}" not found in ${org.name}.`);

			const links = await runtime.api.listAgentRuntimes(agent.memberId);

			if (flags.json) {
				printJson(links);
				return;
			}

			if (links.length === 0) {
				console.log(dim(`No runtimes linked to ${agent.name} in ${org.name}.`));
				return;
			}

			console.log(`${brand("▸ yello")} ${dim("runtimes for")} ${bold(agent.name)} ${dim(`in ${org.name}`)}\n`);
			for (const link of links) {
				const capabilities = link.capabilities
					.filter((grant) => grant.status === "active")
					.map((grant) => grant.capability);
				console.log(`  ${bold(link.runtimeName)}  ${dim(`host: ${link.hostName}`)}  ${dim(link.status)}`);
				console.log(`  ${dim(`id: ${link.id} · created: ${formatDate(link.createdAt)}`)}`);
				if (link.lastUsedAt) console.log(`  ${dim(`last used: ${formatDate(link.lastUsedAt)}`)}`);
				console.log(`  ${dim(`capabilities: ${capabilities.length > 0 ? capabilities.join(", ") : "none"}`)}`);
				console.log();
			}
		}),
});

export default runtimesCommand;
