import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, brand, dim } from "../../lib/format.js";
import { requireAuthenticatedRuntime, resolveRuntimeOrg } from "../../lib/runtime.js";
import { printRequestDetail } from "./format.js";

const showCommand = defineCommand({
	name: "show",
	description: "Show a friend request",
	options: {
		org: option(z.string().optional(), {
			description: "Target organization by name, slug, or id",
		}),
	},
	handler: async ({ flags, positional }) => {
		const requestId = positional[0];
		if (!requestId) throw new Error("Specify a friend request ID.");

		const runtime = await requireAuthenticatedRuntime();
		const org = await resolveRuntimeOrg(runtime, flags.org);
		const [incoming, outgoing] = await Promise.all([
			runtime.api.listFriendRequests(org.id, "incoming"),
			runtime.api.listFriendRequests(org.id, "outgoing"),
		]);
		const request = [...incoming, ...outgoing].find((candidate) => candidate.id === requestId);
		if (!request) throw new Error(`Friend request "${requestId}" not found in ${org.name}.`);

		console.log(`${brand("▸ yello")} ${bold("friend request")} ${dim(`in ${org.name}`)}\n`);
		printRequestDetail(request);
	},
});

export default showCommand;
