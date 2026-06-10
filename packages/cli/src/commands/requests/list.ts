import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, brand, dim } from "../../lib/format.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireAuthenticatedRuntime, resolveRuntimeOrg } from "../../lib/runtime.js";
import { ACTIVE_REQUEST_STATUSES, printRequestSummary } from "./format.js";

const listCommand = defineCommand({
	name: "list",
	description: "List friend requests",
	options: {
		org: option(z.string().optional(), {
			description: "Target organization by name, slug, or id",
		}),
		direction: option(z.enum(["incoming", "outgoing"]).default("incoming"), {
			description: "Request direction: incoming or outgoing",
		}),
		all: option(z.boolean().default(false), {
			description: "Include accepted, rejected, and denied requests",
			argumentKind: "flag",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const org = await resolveRuntimeOrg(runtime, flags.org);
			const requests = await runtime.api.listFriendRequests(org.id, flags.direction);
			const visible = flags.all
				? requests
				: requests.filter((request) => ACTIVE_REQUEST_STATUSES.includes(request.status));

			if (flags.json) {
				printJson(visible);
				return;
			}

			if (visible.length === 0) {
				const scope = flags.all ? "friend requests" : "pending friend requests";
				console.log(dim(`No ${flags.direction} ${scope} in ${org.name}.`));
				return;
			}

			const scope = flags.all ? "friend requests" : "pending friend requests";
			console.log(`${brand("▸ yello")} ${dim(`${flags.direction} ${scope} in`)} ${bold(org.name)}\n`);
			for (const request of visible) {
				printRequestSummary(request);
			}
		}),
});

export default listCommand;
