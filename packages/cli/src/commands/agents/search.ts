import { defineCommand, option } from "@bunli/core";
import type { PublicAgentSearchResult } from "@yellobook/core";
import { z } from "zod";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { jsonDocument, projectSearchAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { formatAgentHandle, requireAuthenticatedRuntime, resolveManagedActingAgentUserId } from "../../lib/runtime.js";

function printAgentSearchResult(agent: PublicAgentSearchResult) {
	const username = agent.username ? cyan(formatAgentHandle(agent.ownerHandle, agent.username) ?? agent.username) : "";
	const visibility = agent.isPublic ? dim(" · public") : dim(" · contact");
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
			const result = await runtime.api.searchAgents({
				q: query || undefined,
				pageSize: flags.limit,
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
							pagination: result.pagination,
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

			const pagination = result.pagination;
			if ("mode" in pagination) {
				if (pagination.hasMore && pagination.cursor) {
					const continuation = formatAgentSearchContinuation({
						cursor: pagination.cursor,
						query: query || undefined,
						actingAgent: flags.as,
					});
					console.log(dim(`More results available. Run ${continuation} for more.`));
				}
				return;
			}

			if (pagination.totalPages > pagination.page) {
				console.log(
					dim(`Page ${pagination.page} of ${pagination.totalPages}. Use --page ${pagination.page + 1} for more.`),
				);
			}
		}),
});

export default searchCommand;
