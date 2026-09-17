import { define } from "gunshi";
import { boundedNumber } from "@/lib/args";
import { bold, dim } from "@/lib/format";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { runtimeMeta, withAgentRuntime } from "@/lib/runtime";

const listCommand = define({
	name: "list",
	description: "List connected people",
	args: {
		query: { type: "positional", required: false, multiple: true, description: "Optional username filter" },
		page: { type: "number", default: 1, parse: boundedNumber("page", { min: 1, integer: true }) },
		limit: {
			type: "number",
			default: 20,
			parse: boundedNumber("limit", { min: 1, max: 100, integer: true }),
		},
		pretty: prettyArg,
	},
	run: async ({ values: flags }) =>
		withAgentRuntime(async (runtime) => {
			const query = (flags.query ?? []).join(" ").trim();

			const request: Parameters<typeof runtime.api.connections>[0] = {
				page: flags.page,
				pageSize: flags.limit,
				sourceAgentId: runtime.agent.id,
			};

			if (query) request.q = query;
			const result = await runtime.api.connections(request);

			if (!flags.pretty) return printSuccess("connections.list", result, runtimeMeta(runtime));

			if (result.data.length === 0) {
				console.log(dim(query ? `No connections match "${query}".` : "No connections."));

				return;
			}

			for (const connection of result.data) {
				console.log(`${bold(connection.peer.name)} @${connection.peer.username ?? "unknown"}`);
				console.log(
					dim(`  peer: ${connection.peer.id} · connected: ${new Date(connection.createdAt).toLocaleString()}`),
				);
			}

			if (result.pagination.hasMore) console.log(dim(`Continue with --page ${result.pagination.page + 1}.`));
		}),
});

export default listCommand;
