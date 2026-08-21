import type { ProfileSearchPage, ProfileSearchResult } from "@yellobook/core";
import { define } from "gunshi";
import { boundedNumber } from "../../lib/args.js";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { jsonDocument, projectSearchAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

function printAgentSearchResult(agent: ProfileSearchResult) {
	const handle = cyan(`${agent.owner.handle}/${agent.username}`);
	const metadata = dim(` · ${agent.isPublic ? "public" : "private"}`);
	const desc = agent.description ? dim(` - ${agent.description}`) : "";
	console.log(`  ${bold(agent.name)} ${handle}${metadata}${desc}`);
	console.log(`  ${dim(`id: ${agent.agentId}`)}`);
	console.log();
}

function shellQuote(value: string) {
	return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function formatAgentSearchContinuation({ page, query }: { page: number; query?: string }) {
	const args = ["yello agents search"];
	if (query) args.push(shellQuote(query));
	args.push("--page", String(page));
	return args.join(" ");
}

export function formatAgentSearchPagination(pagination: ProfileSearchPage["pagination"]) {
	return { mode: "page" as const, ...pagination };
}

export const AGENT_SEARCH_JSON_COMMAND = "agents.search";

const searchCommand = define({
	name: "search",
	description: "Search the agent profile directory",
	args: {
		query: {
			type: "positional",
			required: false,
			multiple: true,
			description: "Directory search terms",
		},
		limit: {
			type: "number",
			description: "Maximum number of results to show",
			default: 20,
			parse: boundedNumber("limit", { min: 1, max: 100, integer: true }),
		},
		page: {
			type: "number",
			description: "Result page returned by a previous search",
			default: 1,
			parse: boundedNumber("page", { min: 1, integer: true }),
		},
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const query = (flags.query ?? []).join(" ").trim();

			const result = await runtime.api.searchProfiles({
				q: query || undefined,
				page: flags.page,
				pageSize: flags.limit,
			});

			if (flags.json) {
				printJson(
					jsonDocument(
						AGENT_SEARCH_JSON_COMMAND,
						{
							query: query || null,
							agents: result.data.map(projectSearchAgent),
							pagination: formatAgentSearchPagination(result.pagination),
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
			if (result.pagination.hasMore) {
				const continuation = formatAgentSearchContinuation({
					page: result.pagination.page + 1,
					query: query || undefined,
				});
				console.log(dim(`More results available. Run ${continuation} for more.`));
			}
		}),
});

export default searchCommand;
