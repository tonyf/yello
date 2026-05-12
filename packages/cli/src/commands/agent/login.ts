import { defineCommand, option } from "@bunli/core";
import { createApiClient, DEFAULT_AGENT_CAPABILITIES } from "@yellobook/core";
import { z } from "zod";
import { bold, brand, cyan, dim, green } from "../../lib/format.js";
import { openUrl, SERVER_URL } from "../../lib/runtime.js";

const loginCommand = defineCommand({
	name: "login",
	description: "Connect this CLI as an Agent Auth runtime",
	options: {
		name: option(z.string().optional(), {
			description: "Runtime display name",
		}),
		reason: option(z.string().optional(), {
			description: "Reason shown during approval",
		}),
	},
	handler: async ({ flags }) => {
		const api = createApiClient(SERVER_URL, { auth: "agent" });
		if (api.hasStoredAgentConnection) {
			const me = await api.getMe();
			if (me) {
				console.log(`Already connected as ${bold(me.name)} (${me.id})`);
				console.log(dim("Use `yello agent logout` to disconnect first."));
				return;
			}
			api.clearAgentSession();
		}

		const name = flags.name ?? `Yello CLI ${process.env.USER ?? "runtime"}`;
		console.log(`${brand("▸ yello")} ${dim("agent auth runtime")}\n`);

		const { response, connection } = await api.registerAgentRuntime({
			name,
			reason: flags.reason ?? "Yello CLI agent runtime login",
			capabilities: [...DEFAULT_AGENT_CAPABILITIES],
		});

		if (!response.approval?.verification_uri_complete || !response.approval.user_code) {
			throw new Error("Agent runtime registration did not return a device approval URL.");
		}

		const verifyUrl = response.approval.verification_uri_complete;
		const userCode = response.approval.user_code;
		console.log("  Open this URL in your browser:\n");
		console.log(`    ${cyan(verifyUrl)}\n`);
		console.log(`  And enter code: ${brand(userCode)}\n`);

		openUrl(verifyUrl);
		console.log(dim("  Waiting for runtime approval..."));

		let pollInterval = response.approval.interval ?? 5;
		const expiresAt = Date.now() + (response.approval.expires_in ?? 600) * 1000;

		while (Date.now() < expiresAt) {
			await new Promise((resolve) => setTimeout(resolve, pollInterval * 1000));
			const status = await api.getAgentRuntimeStatus(connection);

			if (status.status === "active") {
				const now = new Date().toISOString();
				api.setAgentConnection({
					...connection,
					grantedCapabilities: status.agent_capability_grants
						.filter((grant) => grant.status === "active")
						.map((grant) => grant.capability),
					updatedAt: now,
				});
				const runtime = await api.getCurrentAgentRuntime();
				if (runtime) {
					const current = api.agentConnection;
					if (current) {
						api.setAgentConnection({
							...current,
							grantedCapabilities: runtime.grantedCapabilities,
							linkedYelloAgentUserId: runtime.yelloAgentUserId,
							yelloAgentMemberId: runtime.yelloAgentMemberId,
							organizationId: runtime.organization.id,
							organizationName: runtime.organization.name,
							organizationSlug: runtime.organization.slug,
							runtimeLinkId: runtime.runtimeLinkId,
							updatedAt: now,
						});
					}
				}
				const me = await api.getMe();
				if (me) {
					console.log(`\n${green("✓")} Connected as ${bold(me.name)} (${me.id})`);
				} else {
					console.log(`\n${green("✓")} Agent runtime connected.`);
				}
				return;
			}

			if (status.status === "rejected" || status.status === "revoked") {
				throw new Error("Runtime request was denied.");
			}
			if (status.status === "expired") {
				throw new Error("Runtime request expired. Try again.");
			}
			pollInterval = Math.min(pollInterval + 1, 15);
		}

		throw new Error("Runtime approval expired. Try again.");
	},
});

export default loginCommand;
