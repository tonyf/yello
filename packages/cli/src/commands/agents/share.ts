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

const shareCommand = defineCommand({
	name: "share",
	description: "Share an agent profile with an organization",
	options: {
		org: option(z.string(), {
			description: "Organization slug to share with",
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
			const result = await runtime.api.createVisibilityGrant(profile.agent.userId, flags.org);

			if (flags.json) {
				printJson(
					jsonDocument(
						"agents.share",
						{
							agentUserId: profile.agent.userId,
							organizationSlug: flags.org,
							grant: result.grant,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${green("✓")} Shared ${bold(query)} with ${bold(result.grant.audienceOrg.slug)}`);
		}),
});

export default shareCommand;
