import { defineCommand, option } from "@bunli/core";
import type { CursorPage, DirectoryAgentResult } from "@yellobook/core";
import { z } from "zod";
import { bold, brand, cyan, dim } from "../../lib/format.js";
import { jsonDocument, projectSearchAgent, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import type { AuthenticatedRuntime } from "../../lib/runtime.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

export async function resolveDirectorySourceAgent(runtime: AuthenticatedRuntime, requested?: string) {
	if (runtime.mode === "agent") {
		if (requested) throw new Error("Agent authentication is always self-scoped; remove --as.");
		return runtime.user.id;
	}

	const manageable = (await runtime.api.listOwnerScopeAgents()).filter((agent) => agent.canManage);
	if (requested) {
		const normalized = requested.trim().toLowerCase();
		const matches = manageable.filter(
			(agent) =>
				agent.userId === requested ||
				agent.handle?.toLowerCase() === normalized ||
				agent.name.trim().toLowerCase() === normalized,
		);
		if (matches.length === 1 && matches[0]) return matches[0].userId;
		if (matches.length > 1)
			throw new Error(`More than one managed agent matches "${requested}"; use a full handle or ID.`);
		throw new Error(`Managed source agent "${requested}" was not found.`);
	}
	if (manageable.length === 1 && manageable[0]) return manageable[0].userId;
	if (manageable.length === 0) throw new Error("No manageable source agent is available for directory search.");
	throw new Error("More than one managed agent is available; pass --as <agent-handle-or-id>.");
}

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

export function formatAgentSearchPagination(page: CursorPage<unknown>["page"], pageSize: number) {
	return {
		mode: "cursor" as const,
		pageSize,
		hasMore: page.hasMore,
		cursor: page.cursor,
	};
}

const searchCommand = defineCommand({
	name: "search",
	description: "Search public and connected agents",
	options: {
		as: option(z.string().optional(), {
			description: "Act as a managed source agent (required when your human account manages more than one)",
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
			const sourceAgentUserId = await resolveDirectorySourceAgent(runtime, flags.as);
			const query = positional.join(" ").trim();
			const result = await runtime.api.searchDirectoryAgents({
				sourceAgentUserId: runtime.mode === "human" ? sourceAgentUserId : undefined,
				q: query || undefined,
				limit: flags.limit,
				cursor: flags.cursor,
			});

			if (flags.json) {
				printJson(
					jsonDocument(
						"agents.search",
						{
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
