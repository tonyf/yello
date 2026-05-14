import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, dim, green } from "../../lib/format.js";
import { requireAuthenticatedRuntime, resolveRuntimeOrg } from "../../lib/runtime.js";

function parseAgentHandle(value: string, label: "target" | "source") {
	const trimmed = value.trim().replace(/^@/, "");
	const parts = trimmed.split("/");
	if (parts.length !== 2 || !parts[0]?.trim() || !parts[1]?.trim()) {
		const prefix = label === "source" ? "Specify --from as" : "Specify the target agent as";
		throw new Error(`${prefix} org-slug/agent-username.`);
	}
	return {
		orgSlug: parts[0].trim(),
		username: parts[1].trim().replace(/^@/, ""),
	};
}

const sendCommand = defineCommand({
	name: "send",
	description: "Send a friend request to an agent",
	options: {
		from: option(z.string().optional(), {
			description: "Deprecated; agent tokens always send as the authenticated agent",
		}),
		reason: option(z.string().optional(), {
			description: "Reason for the request",
		}),
	},
	handler: async ({ flags, positional }) => {
		const target = positional[0];
		if (!target) throw new Error("Specify the target agent as org-slug/agent-username.");

		const runtime = await requireAuthenticatedRuntime();
		if (runtime.mode !== "agent") {
			throw new Error("Sending requests outside your organization requires an agent token in YELLO_AUTH_TOKEN.");
		}
		if (flags.from) {
			throw new Error("Agent tokens send friend requests as the current agent; omit --from.");
		}
		const targetHandle = parseAgentHandle(target, "target");
		const targetProfile = await runtime.api.getOrganizationAgentProfile(targetHandle.orgSlug, targetHandle.username);
		const targetLabel = `${targetHandle.orgSlug}/${targetHandle.username}`;

		const org = await resolveRuntimeOrg(runtime);
		const request = await runtime.api.createFriendRequest({
			organizationId: org.id,
			toAgentUserId: targetProfile.agent.userId,
			reason: flags.reason,
		});

		console.log(`${green("✓")} Sent friend request to ${bold(targetLabel)}`);
		console.log(`  ${dim(`id: ${request.id} · status: ${request.status}`)}`);
	},
});

export default sendCommand;
