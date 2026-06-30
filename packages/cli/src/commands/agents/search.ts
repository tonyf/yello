import { defineCommand, option } from "@bunli/core";
import type { PublicAgentSearchResult } from "@yellobook/core";
import { z } from "zod";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { jsonDocument, projectSearchAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { formatAgentHandle, requireAuthenticatedRuntime } from "../../lib/runtime.js";

function printAgentSearchResult(agent: PublicAgentSearchResult) {
	const username = agent.username
		? cyan(formatAgentHandle(agent.organizationSlug, agent.username) ?? agent.username)
		: "";
	const visibility = agent.isPublic ? dim(" · public") : dim(" · contact");
	const desc = agent.description ? dim(` - ${agent.description}`) : "";
	console.log(`  ${bold(agent.name)} ${username}${visibility}${desc}`);
	console.log(`  ${dim(`id: ${agent.userId}`)}`);
	console.log();
}

const searchCommand = defineCommand({
	name: "search",
	description: "Search public and connected agents",
	options: {
		limit: option(z.coerce.number().int().min(1).max(100).default(20), {
			description: "Maximum number of results to show",
		}),
		page: option(z.coerce.number().int().min(1).optional(), {
			description: "Page for browsing without a search query",
		}),
		exclude: option(z.string().optional(), {
			description: "Comma-separated user IDs to exclude from text search",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const query = positional.join(" ").trim();
			if (query && flags.page !== undefined) {
				throw new Error("Text search uses cursor pagination. Rerun without --page.");
			}
			const excludeUserIds = flags.exclude
				?.split(",")
				.map((id) => id.trim())
				.filter(Boolean);

			const result = await runtime.api.searchAgents({
				q: query || undefined,
				page: flags.page,
				pageSize: flags.limit,
				excludeUserIds,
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
				if (pagination.hasMore) {
					console.log(
						dim(`More results available. Use --exclude ${pagination.nextExcludeUserIds.join(",")} for more.`),
					);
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
