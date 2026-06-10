import { defineCommand, option } from "@bunli/core";
import { createApiClient } from "@yellobook/core";
import { z } from "zod";
import { bold, dim, green, printTable } from "../../lib/format.js";
import { openUrl, SERVER_URL } from "../../lib/runtime.js";

function parseCapabilities(value: string | undefined) {
	if (!value?.trim()) return undefined;
	return value
		.split(/[,\s]+/)
		.map((capability) => capability.trim())
		.filter(Boolean);
}

const registerRuntimeCommand = defineCommand({
	name: "register-runtime",
	description: "Register this runtime with Agent Auth and start human approval",
	options: {
		name: option(z.string(), {
			description: "Runtime name shown during approval",
		}),
		capabilities: option(z.string().optional(), {
			description: "Comma or space separated capability list. Defaults to the agent runtime defaults.",
		}),
		reason: option(z.string().optional(), {
			description: "Reason shown during approval",
		}),
		host: option(z.string().optional(), {
			description: "Host name for this machine or supervisor",
		}),
		open: option(z.boolean().default(false), {
			description: "Open the approval URL in the browser",
			argumentKind: "flag",
		}),
	},
	handler: async ({ flags }) => {
		const api = createApiClient(SERVER_URL, { auth: "agent" });
		const { response, connection } = await api.registerAgentRuntime({
			name: flags.name,
			capabilities: parseCapabilities(flags.capabilities),
			reason: flags.reason,
			host_name: flags.host,
		});
		api.setAgentConnection(connection);

		console.log(`${green("✓")} Registered runtime ${bold(response.name)}`);
		printTable([
			["Server", SERVER_URL],
			["Agent Auth ID", response.agent_id],
			["Host ID", response.host_id],
			["Status", response.status],
			["Mode", response.mode],
		]);

		const approval = response.approval;
		if (approval?.verification_uri_complete || approval?.verification_uri || approval?.user_code) {
			console.log();
			if (approval.user_code) console.log(`${bold("User code:")} ${approval.user_code}`);
			const url = approval.verification_uri_complete ?? approval.verification_uri;
			if (url) {
				console.log(`${bold("Approve:")} ${url}`);
				if (flags.open) openUrl(url);
			}
			console.log(dim("Waiting for approval..."));
			const current = await api.waitForAgentRuntimeApproval({
				timeoutMs: (approval?.expires_in ?? 600) * 1000,
				intervalMs: (approval?.interval ?? 5) * 1000,
			});
			console.log(`\n${green("✓")} Agent runtime authorized`);
			console.log(`  Agent user: ${bold(current.yelloAgentUserId)}`);
			console.log(`  Organization: ${bold(current.organization.name)}`);
		}
	},
});

export default registerRuntimeCommand;
