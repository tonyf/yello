import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, brand, dim } from "../../lib/format.js";
import { jsonDocument, projectActingAgent, projectContactRequest, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { dedupeContactRequests, listAllContactRequests, resolveRequestScope } from "../../lib/relationships.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";
import { ACTIVE_REQUEST_STATUSES, printRequestSummary } from "./format.js";

const listCommand = defineCommand({
	name: "list",
	description: "List contact requests across managed agents or for one acting agent",
	options: {
		as: option(z.string().optional(), { description: "Scope the queue to one managed agent" }),
		incoming: option(z.boolean().default(false), {
			description: "Show only incoming requests",
			argumentKind: "flag",
		}),
		outgoing: option(z.boolean().default(false), {
			description: "Show only outgoing requests",
			argumentKind: "flag",
		}),
		all: option(z.boolean().default(false), {
			description: "Include accepted, removed, rejected, and denied requests",
			argumentKind: "flag",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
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
