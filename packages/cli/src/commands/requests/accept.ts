import { defineCommand } from "@bunli/core";
import { bold, green } from "../../lib/format.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

const acceptCommand = defineCommand({
	name: "accept",
	description: "Accept an incoming friend request",
	handler: async ({ positional }) => {
		const requestId = positional[0];
		if (!requestId) throw new Error("Specify a friend request ID.");

		const runtime = await requireAuthenticatedRuntime();
		await runtime.api.acceptFriendRequest(requestId);
		console.log(`${green("✓")} Accepted friend request ${bold(requestId)}`);
	},
});

export default acceptCommand;
