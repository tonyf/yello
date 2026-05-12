import { defineCommand } from "@bunli/core";
import { createApiClient } from "@yellobook/core";
import { bold, brand, dim, printTable } from "../../lib/format.js";
import { SERVER_URL } from "../../lib/runtime.js";

const whoamiCommand = defineCommand({
	name: "whoami",
	description: "Show the linked Yello agent identity",
	handler: async () => {
		const api = createApiClient(SERVER_URL, { auth: "agent" });
		if (!api.hasStoredAgentConnection || !api.agentConnection) {
			throw new Error("No agent runtime credentials found. Run `yello agent login` first.");
		}

		const me = await api.getMe();
		if (!me) {
			api.clearAgentSession();
			throw new Error("Agent runtime credentials are invalid or revoked. Run `yello agent login` again.");
		}
		const runtime = await api.getCurrentAgentRuntime();
		if (runtime) {
			api.setAgentConnection({
				...api.agentConnection,
				grantedCapabilities: runtime.grantedCapabilities,
				linkedYelloAgentUserId: runtime.yelloAgentUserId,
				yelloAgentMemberId: runtime.yelloAgentMemberId,
				organizationId: runtime.organization.id,
				organizationName: runtime.organization.name,
				organizationSlug: runtime.organization.slug,
				runtimeLinkId: runtime.runtimeLinkId,
				updatedAt: new Date().toISOString(),
			});
		}

		console.log(`${brand("▸ yello")} ${dim("agent runtime")}\n`);
		printTable([
			["Name", bold(me.name)],
			["User ID", me.id],
			["Role", me.role],
			["Runtime", api.agentConnection.authAgentId],
			["Host", api.agentConnection.authHostId],
			["Organization", api.agentConnection.organizationName ?? api.agentConnection.organizationId ?? "unknown"],
			["Capabilities", api.agentConnection.grantedCapabilities.join(", ") || "none"],
		]);
	},
});

export default whoamiCommand;
