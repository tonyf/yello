import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, brand, dim } from "../../lib/format.js";
import { jsonDocument, projectRuntimeLink, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { formatAgentHandle, getAgentProfilePath, requireAuthenticatedRuntime } from "../../lib/runtime.js";

function formatDate(value: string | null) {
	return value ? new Date(value).toLocaleDateString() : "";
}

function parseAgentHandle(value: string) {
	const parts = value.trim().replace(/^@/, "").split("/");
	if (parts.length !== 2 || !parts[0]?.trim() || !parts[1]?.trim()) {
		throw new Error("Specify --agent as <username>/<agent-username>.");
	}
	return {
		owner: parts[0].trim(),
		username: parts[1].trim().replace(/^@/, ""),
	};
}

const listCommand = defineCommand({
	name: "list",
	description: "List runtime links for an agent",
	options: {
		agent: option(z.string(), {
			description: "Agent handle as <username>/<agent-username>",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const handle = parseAgentHandle(flags.agent);
			const profile = await runtime.api.getAgentProfile(handle.owner, handle.username);

			const links = await runtime.api.listAgentRuntimes(profile.agent.userId);
			const agent = {
				...profile.agent,
				handle: formatAgentHandle(profile.owner.handle, profile.agent.username),
				profilePath: getAgentProfilePath(profile.owner.handle, profile.agent.username),
			};

			if (flags.json) {
				printJson(
					jsonDocument(
						"runtimes.list",
						{
							agent,
							owner: profile.owner,
							runtimes: links.map(projectRuntimeLink),
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			if (links.length === 0) {
				console.log(dim(`No runtimes linked to ${profile.agent.name}.`));
				return;
			}

			console.log(`${brand("▸ yello")} ${dim("runtimes for")} ${bold(profile.agent.name)}\n`);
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

export default listCommand;
