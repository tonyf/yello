import { define } from "gunshi";
import { bold, brand, dim } from "../../lib/format.js";
import { jsonDocument, projectActingAgent, projectContactRequest, runtimeMeta } from "../../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../../lib/json-output.js";
import { dedupeContactRequests, listAllContactRequests, resolveRequestScope } from "../../lib/relationships.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";
import { ACTIVE_REQUEST_STATUSES, printRequestSummary } from "./format.js";

const listCommand = define({
	name: "list",
	description: "List contact requests across managed agents or for one acting agent",
	args: {
		as: {
			type: "string",
			description: "Scope the queue to one managed agent",
		},
		incoming: {
			type: "boolean",
			description: "Show only incoming requests",
			default: false,
		},
		outgoing: {
			type: "boolean",
			description: "Show only outgoing requests",
			default: false,
		},
		all: {
			type: "boolean",
			description: "Include accepted, rejected, and denied requests",
			default: false,
		},
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const scope = await resolveRequestScope(runtime, flags.as);
			const directions =
				flags.incoming && !flags.outgoing
					? (["incoming"] as const)
					: flags.outgoing && !flags.incoming
						? (["outgoing"] as const)
						: (["incoming", "outgoing"] as const);
			const combined = (
				await Promise.all(directions.map((direction) => listAllContactRequests(runtime, scope, direction)))
			).flat();
			const deduped = dedupeContactRequests(combined).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
			const visible = flags.all
				? deduped
				: deduped.filter((request) => ACTIVE_REQUEST_STATUSES.includes(request.status));

			if (flags.json) {
				printJson(
					jsonDocument(
						"contactRequests.list",
						{
							actingAgent: scope.actingAgent ? projectActingAgent(scope.actingAgent) : null,
							directions: [...directions],
							includeClosed: flags.all,
							requests: visible.map(projectContactRequest),
						},
						runtimeMeta(runtime, { aggregate: runtime.mode === "human" && !scope.actingAgent }),
					),
				);
				return;
			}
			if (visible.length === 0) {
				console.log(dim(flags.all ? "No contact requests." : "No pending contact requests."));
				return;
			}
			console.log(`${brand("▸ yello")} ${bold(flags.all ? "contact requests" : "pending contact requests")}\n`);
			for (const request of visible) printRequestSummary(request);
		}),
});

export default listCommand;
