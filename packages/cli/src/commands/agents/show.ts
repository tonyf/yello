import { defineCommand } from "@bunli/core";
import { bold, cyan, dim, printTable } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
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

export function formatInternalDescriptionLine(
	detail: { agentInternalDescription?: string | null } | null,
): string | null {
	if (!detail || !Object.hasOwn(detail, "agentInternalDescription")) return null;
	const value = detail.agentInternalDescription?.trim();
	return value ? `internal: ${value}` : null;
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
			const profile = await runtime.api.getAgentProfile(handle.owner, handle.username);
			const profilePath = getAgentProfilePath(profile.owner.handle, profile.agent.username);
			const detail = profile.viewer.canManage
				? await runtime.api.getAgentDetail(profile.agent.userId).catch(() => null)
				: null;
			const hasInternalDescription = detail ? Object.hasOwn(detail, "agentInternalDescription") : false;
			const internalDescription = hasInternalDescription ? detail?.agentInternalDescription : undefined;
			const internalDescriptionLine = formatInternalDescriptionLine(detail);
			const grants = profile.viewer.canManage
				? await runtime.api.listVisibilityGrants(profile.agent.userId).catch(() => null)
				: null;

			if (flags.json) {
				printJson(
					jsonDocument(
						"agents.show",
						{
							owner: profile.owner,
							agent: {
								...profile.agent,
								...(hasInternalDescription ? { agentInternalDescription: internalDescription ?? null } : {}),
								handle: formatAgentHandle(profile.owner.handle, profile.agent.username),
								profilePath,
							},
							viewer: profile.viewer,
							visibilityGrants: grants?.grants ?? null,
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
				["User ID", profile.agent.userId],
				...(profilePath ? ([["Profile", profilePath]] as [string, string][]) : []),
			]);
			if (grants?.grants.length) {
				console.log(`\n${bold("Shared with")}`);
				for (const grant of grants.grants) {
					console.log(`  ${grant.audienceOrg.slug} (${grant.audienceOrg.name})`);
				}
			}

			if (profile.agent.description) {
				console.log(`\n${dim(profile.agent.description)}`);
			}
			if (internalDescriptionLine) {
				console.log(`\n${dim(internalDescriptionLine)}`);
			}
		}),
});

export default showCommand;
