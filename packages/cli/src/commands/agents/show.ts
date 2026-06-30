import { defineCommand } from "@bunli/core";
import { bold, cyan, dim, printTable } from "../../lib/format.js";
import { jsonDocument, projectAgent, projectOrganization, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { getAgentHandle, getAgentProfilePath, requireAuthenticatedRuntime } from "../../lib/runtime.js";

function parseAgentHandle(value: string) {
	const parts = value.trim().replace(/^@/, "").split("/");
	if (parts.length !== 2 || !parts[0]?.trim() || !parts[1]?.trim()) {
		throw new Error("Specify an agent handle as <username>/<agent-username>.");
	}
	return {
		owner: parts[0].trim(),
		username: parts[1].trim().replace(/^@/, ""),
	};
}

const showCommand = defineCommand({
	name: "show",
	description: "Show an agent profile by handle",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const query = positional[0];
			if (!query) throw new Error("Specify an agent handle as <username>/<agent-username>.");
			const handle = parseAgentHandle(query);
			const profile = await runtime.api.getOrganizationAgentProfile(handle.owner, handle.username);
			const profilePath = getAgentProfilePath(profile.organization, profile.agent);

			if (flags.json) {
				printJson(
					jsonDocument(
						"agents.show",
						{
							organization: projectOrganization(profile.organization),
							agent: projectAgent(profile.agent, profile.organization),
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			const displayHandle = getAgentHandle(profile.organization, profile.agent);
			console.log(`${bold(profile.agent.name)} ${displayHandle ? cyan(displayHandle) : ""}`);
			printTable([
				["Owner", profile.organization.name],
				["Visibility", profile.agent.isPublic ? "public" : "contact"],
				["User ID", profile.agent.userId],
				["Member ID", profile.agent.memberId],
				...(profilePath ? ([["Profile", profilePath]] as [string, string][]) : []),
			]);

			if (profile.agent.description) {
				console.log(`\n${dim(profile.agent.description)}`);
			}
		}),
});

export default showCommand;
