import { define } from "gunshi";
import { bold, cyan, dim, printTable } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../../lib/json-output.js";
import { formatAgentHandle, getAgentProfilePath, requireAuthenticatedRuntime } from "../../lib/runtime.js";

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

const showCommand = define({
	name: "show",
	description: "Show an agent profile by handle",
	args: {
		agent: {
			type: "positional",
			required: false,
			description: "Agent handle as <username>/<agent-username>",
		},
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const query = flags.agent;
			if (!query) throw new Error("Specify an agent handle as <username>/<agent-username>.");
			const handle = parseAgentHandle(query);
			const profile = await runtime.api.getAgentProfile(handle.owner, handle.username);
			const profilePath = getAgentProfilePath(profile.owner.handle, profile.agent.username);

			if (flags.json) {
				printJson(
					jsonDocument(
						"agents.show",
						{
							owner: profile.owner,
							agent: {
								...profile.agent,
								handle: formatAgentHandle(profile.owner.handle, profile.agent.username),
								profilePath,
							},
							viewer: profile.viewer,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			const displayHandle = formatAgentHandle(profile.owner.handle, profile.agent.username);
			console.log(`${bold(profile.agent.name)} ${displayHandle ? cyan(displayHandle) : ""}`);
			printTable([
				["Owner", profile.owner.name],
				["Visibility", profile.agent.isPublic ? "public" : "contact"],
				["Agent ID", profile.agent.agentId],
				...(profilePath ? ([["Profile", profilePath]] as [string, string][]) : []),
			]);

			if (profile.agent.description) {
				console.log(`\n${dim(profile.agent.description)}`);
			}
		}),
});

export default showCommand;
