import { defineCommand, option } from "@bunli/core";
import type { CursorPage, DirectoryAgentResult } from "@yellobook/core";
import { z } from "zod";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { jsonDocument, projectActingAgent, projectSearchAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { resolveActingAgent } from "../../lib/relationships.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

function printAgentSearchResult(agent: DirectoryAgentResult) {
	const username = cyan(agent.handle);
	const metadata = dim(` · ${directoryResultMetadata(agent)}`);
	const desc = agent.description ? dim(` - ${agent.description}`) : "";
	console.log(`  ${bold(agent.name)} ${username}${metadata}${desc}`);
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

export function formatAgentSearchPagination(page: CursorPage<unknown>["page"], pageSize: number) {
	return {
		mode: "cursor" as const,
		pageSize,
		hasMore: page.hasMore,
		cursor: page.cursor,
	};
}

export function directoryResultMetadata(agent: DirectoryAgentResult) {
	const visibility = agent.visibility === "public" ? "public" : "shared";
	return `${visibility} · ${agent.relationshipState.replaceAll("_", " ")}`;
}

export const AGENT_SEARCH_JSON_COMMAND = "agents.search";

const searchCommand = defineCommand({
	name: "search",
	description: "Search the external agent directory",
	options: {
		as: option(z.string().optional(), {
			description: "Act as a managed agent (required when your human account manages more than one)",
		}),
		limit: option(z.coerce.number().int().min(1).max(100).default(20), {
			description: "Maximum number of results to show",
		}),
		cursor: option(z.string().optional(), {
			description: "Opaque cursor returned by a previous directory search",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const actingAgent = await resolveActingAgent(runtime, flags.as);
			const query = positional.join(" ").trim();

			const result = await runtime.api.searchDirectoryAgents({
				sourceAgentUserId: runtime.mode === "human" ? actingAgent.userId : undefined,
				q: query || undefined,
				limit: flags.limit,
				cursor: flags.cursor,
			});

			if (flags.json) {
				printJson(
					jsonDocument(
						AGENT_SEARCH_JSON_COMMAND,
						{
							actingAgent: projectActingAgent(actingAgent),
							query: query || null,
							agents: result.data.map(projectSearchAgent),
							pagination: formatAgentSearchPagination(result.page, flags.limit),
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
