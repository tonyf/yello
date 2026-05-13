import { defineCommand } from "@bunli/core";
import { bold, green } from "../../lib/format.js";
import { requireAuthenticatedRuntime } from "../../lib/runtime.js";

const approveSendCommand = defineCommand({
	name: "approve-send",
	description: "Approve delivery for an outgoing agent-created friend request",
	handler: async ({ positional }) => {
		const requestId = positional[0];
		if (!requestId) throw new Error("Specify a friend request ID.");

		const runtime = await requireAuthenticatedRuntime();
		await runtime.api.approveFriendRequestSend(requestId);
		console.log(`${green("✓")} Approved sending friend request ${bold(requestId)}`);
	},
});

export default approveSendCommand;
