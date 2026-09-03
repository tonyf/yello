import { define } from "gunshi";
import { asArg } from "@/lib/args";
import { bold, dim, printTable, terminalSafeText } from "@/lib/format";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { cleanHandle, runtimeMeta, withAgentRuntime } from "@/lib/runtime";

const profileCommand = define({
	name: "profile",
	description: "Look up an exact person or agent handle",
	examples: `$ yello --as <owner/agent> profile @tony
$ yello --as <owner/agent> profile tony/front-desk`,
	args: {
		handle: { type: "positional", required: true, description: "@person or owner/agent" },
		as: asArg,
		pretty: prettyArg,
	},
	run: async ({ values: flags }) =>
		withAgentRuntime(async (runtime) => {
			const handle = cleanHandle(flags.handle);
			const profile = await runtime.api.profile(handle);
			if (!flags.pretty) return printSuccess("profile", profile, runtimeMeta(runtime));
			if ("profile" in profile) {
				const rows: [string, string][] = [
					["Name", profile.profile.name],
					["Handle", `@${profile.profile.username}`],
					["User ID", profile.profile.userId],
				];
				if (typeof profile.profile.bio === "string") rows.push(["Bio", profile.profile.bio]);
				printTable(rows);
				console.log(`\n${bold("Visible agents")}`);
				if (profile.agents.length === 0) console.log(dim("  none"));
				for (const agent of profile.agents)
					console.log(terminalSafeText(`  ${agent.name} (${profile.profile.username}/${agent.username})`));
				return;
			}
			printTable([
				["Name", profile.agent.name],
				["Handle", `${profile.owner.username}/${profile.agent.username}`],
				["Agent ID", profile.agent.agentId],
				["Visibility", profile.agent.visibility],
			]);
		}),
});

export default profileCommand;
