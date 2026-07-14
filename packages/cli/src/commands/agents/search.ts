import { defineCommand, option } from "@bunli/core";
import type { DirectoryAgentResult } from "@yellobook/core";
import { z } from "zod";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { jsonDocument, projectSearchAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime, resolveManagedActingAgentUserId } from "../../lib/runtime.js";

function printAgentSearchResult(agent: DirectoryAgentResult) {
	const username = cyan(agent.handle);
	const visibility = dim(` · ${agent.visibility === "public" ? "public" : "shared"}`);
	const desc = agent.description ? dim(` - ${agent.description}`) : "";
	console.log(`  ${bold(agent.name)} ${username}${visibility}${desc}`);
	console.log(`  ${dim(`id: ${agent.userId}`)}`);
	console.log();
}

function shellQuote(value: string) {
	return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function formatAgentSearchContinuation({
	cursor,
	query,
	actingAgent,
}: {
	cursor: string;
	query?: string;
	actingAgent?: string;
}) {
	const args = ["yello agents search"];
	if (query) args.push(shellQuote(query));
	if (actingAgent) args.push("--as", shellQuote(actingAgent));
	args.push("--cursor", shellQuote(cursor));
	return args.join(" ");
}

const searchCommand = defineCommand({
	name: "search",
	description: "Search public and connected agents",
	options: {
		limit: option(z.coerce.number().int().min(1).max(100).default(20), {
			description: "Maximum number of results to show",
		}),
		cursor: option(z.string().optional(), {
			description: "Opaque cursor returned by a previous directory search",
		}),
		as: option(z.string().optional(), {
			description: "Managed source agent for a human directory search",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const sourceAgentUserId =
				runtime.mode === "human"
					? resolveManagedActingAgentUserId(runtime, await runtime.api.listOwnerScopeAgents(), flags.as)
					: undefined;
			const query = positional.join(" ").trim();
			const result = await runtime.api.searchDirectoryAgents({
				q: query || undefined,
				limit: flags.limit,
				cursor: flags.cursor,
				sourceAgentUserId,
			});

			if (flags.json) {
				printJson(
					jsonDocument(
						"agents.search",
						{
							query: query || null,
							agents: result.data.map(projectSearchAgent),
							pagination: result.page,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			if (result.data.length === 0) {
				console.log(dim(query ? `No agents found for "${query}".` : "No discoverable agents found."));
				return;
			}

			const scope = query ? `agents matching "${query}"` : "discoverable agents";
			console.log(`${brand("▸ yello")} ${dim(scope)}\n`);
			for (const agent of result.data) {
				printAgentSearchResult(agent);
			}
			if (result.page.hasMore && result.page.cursor) {
				const continuation = formatAgentSearchContinuation({
					cursor: result.page.cursor,
					query: query || undefined,
					actingAgent: flags.as,
				});
				console.log(dim(`More results available. Run ${continuation} for more.`));
			}
		}),
});

export default searchCommand;
