import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { bold, green } from "../../lib/format.js";
import { jsonDocument, runtimeMeta } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";
import { requireHumanRuntime } from "../../lib/runtime.js";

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

const unshareCommand = defineCommand({
	name: "unshare",
	description: "Revoke an organization visibility grant for an agent",
	options: {
		org: option(z.string(), {
			description: "Organization slug to revoke",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const query = positional[0];
			if (!query) throw new Error("Specify an agent handle as <username>/<agent-username>.");

			const runtime = await requireHumanRuntime();
			const handle = parseAgentHandle(query);
			const profile = await runtime.api.getAgentProfile(handle.owner, handle.username);
			const grants = await runtime.api.listVisibilityGrants(profile.agent.userId);
			const grant = grants.grants.find((candidate) => candidate.audienceOrg.slug === flags.org);
			if (!grant) throw new Error(`${query} is not shared with organization "${flags.org}".`);

			const result = await runtime.api.deleteVisibilityGrant(profile.agent.userId, grant.id);

			if (flags.json) {
				printJson(
					jsonDocument(
						"agents.unshare",
						{
							agentUserId: profile.agent.userId,
							organizationSlug: flags.org,
							grantId: grant.id,
							deleted: result.deleted,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${green("✓")} Revoked ${bold(flags.org)} visibility for ${bold(query)}`);
		}),
});

export default unshareCommand;
