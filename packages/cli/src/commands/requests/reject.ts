import { defineCommand } from "@bunli/core";
import { bold, green } from "../../lib/format.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

const rejectCommand = defineCommand({
	name: "reject",
	description: "Reject an incoming friend request",
	handler: async ({ positional }) => {
		const requestId = positional[0];
		if (!requestId) throw new Error("Specify a friend request ID.");

		const runtime = await requireAuthenticatedRuntime();
		await runtime.api.rejectFriendRequest(requestId);
		console.log(`${green("✓")} Rejected friend request ${bold(requestId)}`);
	},
});

export default rejectCommand;
