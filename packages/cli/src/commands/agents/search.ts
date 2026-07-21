import { defineCommand, option } from "@bunli/core";
import type { DirectoryPrincipal } from "@yellobook/core";
import { z } from "zod";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

function printPrincipal(principal: DirectoryPrincipal) {
	console.log(`  ${bold(principal.name)} ${cyan(`@${principal.handle}`)}`);
	if (principal.agents.length === 0) {
		console.log(`    ${dim("no visible agents")}`);
		return;
	}
	for (const agent of principal.agents) {
		const description = agent.description ? dim(` - ${agent.description}`) : "";
		console.log(`    ${bold(agent.name)} ${cyan(agent.handle)}${description}`);
		console.log(`    ${dim(`id: ${agent.userId}`)}`);
	}
}

const searchCommand = defineCommand({
	name: "search",
	description: "Search people and organizations with their visible agents",
	options: {
		limit: option(z.coerce.number().int().min(1).max(100).default(20), {
			description: "Maximum number of principals to show",
		}),
		page: option(z.coerce.number().int().min(1).default(1), {
			description: "Directory page to show",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const query = positional.join(" ").trim();
			const result = await runtime.api.searchDirectory({
				q: query || undefined,
				page: flags.page,
				pageSize: flags.limit,
			});

			if (flags.json) {
				printJson(
					jsonDocument(
						"agents.search",
						{ query: query || null, principals: result.data, pagination: result.pagination },
						runtimeMeta(runtime),
					),
				);
				return;
			}

			if (result.data.length === 0) {
				console.log(
					dim(query ? `No people or organizations found for "${query}".` : "No discoverable principals found."),
				);
				return;
			}

			const scope = query ? `people and organizations matching "${query}"` : "discoverable people and organizations";
			console.log(`${brand("▸ yello")} ${dim(scope)}\n`);
			for (const principal of result.data) printPrincipal(principal);
			if (result.pagination.totalPages > result.pagination.page) {
				console.log(dim(`More results available: --page ${result.pagination.page + 1}`));
			}
		}),
});

export default searchCommand;
