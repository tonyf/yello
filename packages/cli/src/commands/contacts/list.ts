import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, brand, dim } from "../../lib/format.js";
import { jsonDocument, projectFriendRequest, projectOrganization, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime, resolveRuntimeOrg } from "../../lib/runtime.js";
import { ACTIVE_REQUEST_STATUSES, printRequestSummary } from "./format.js";

const listCommand = defineCommand({
	name: "list",
	description: "List contact requests",
	options: {
		incoming: option(z.boolean().default(false), {
			description: "Show only incoming contact requests",
			argumentKind: "flag",
		}),
		outgoing: option(z.boolean().default(false), {
			description: "Show only outgoing contact requests",
			argumentKind: "flag",
		}),
		all: option(z.boolean().default(false), {
			description: "Include accepted, rejected, and denied contact requests",
			argumentKind: "flag",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const org = await resolveRuntimeOrg(runtime);
			const directions =
				flags.incoming && !flags.outgoing
					? (["incoming"] as const)
					: flags.outgoing && !flags.incoming
						? (["outgoing"] as const)
						: (["incoming", "outgoing"] as const);
			const requests = (
				await Promise.all(directions.map((direction) => runtime.api.listFriendRequests(org.id, direction)))
			).flat();
			const visible = flags.all
				? requests
				: requests.filter((request) => ACTIVE_REQUEST_STATUSES.includes(request.status));

			if (flags.json) {
				printJson(
					jsonDocument(
						"contacts.list",
						{
							organization: projectOrganization(org),
							directions: [...directions],
							includeClosed: flags.all,
							requests: visible.map(projectFriendRequest),
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			if (visible.length === 0) {
				const scope = flags.all ? "contact requests" : "pending contact requests";
				console.log(dim(`No ${directions.join(" or ")} ${scope}.`));
				return;
			}

			const scope = flags.all ? "contact requests" : "pending contact requests";
			console.log(`${brand("▸ yello")} ${bold(`${directions.join(" + ")} ${scope}`)}\n`);
			for (const request of visible) {
				printRequestSummary(request);
			}
		}),
});

export default listCommand;
