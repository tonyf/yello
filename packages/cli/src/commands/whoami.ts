import { defineCommand } from "@bunli/core";
import { bold, brand, dim, printTable } from "../lib/format.js";
import { jsonDocument, runtimeMeta } from "../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../lib/runtime.js";

const whoamiCommand = defineCommand({
	name: "whoami",
	description: "Show current session info",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			const scopes = runtime.mode === "human" ? await runtime.api.listUserScopes().catch(() => []) : null;

			if (flags.json) {
				printJson(
					jsonDocument(
						"whoami",
						{
							actor:
								runtime.mode === "human"
									? { type: "human", user: runtime.user }
									: { type: "agent", agent: runtime.agent },
							mode: runtime.mode,
							scopes: scopes ?? [],
							agentOwner:
								runtime.mode === "agent"
									? (runtime.agentOwner ?? (await runtime.api.getMyAgentOwner().catch(() => null)))
									: null,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${brand("▸ yello")} ${dim("session")}\n`);
			if (runtime.mode === "human") {
				printTable([
					["Name", bold(runtime.user.name)],
					["Email", runtime.user.email],
					["User ID", runtime.user.id],
					["Mode", runtime.mode],
				]);
				console.log(`\n${bold("Scopes")}`);
				const rows = scopes ?? [];
				if (rows.length === 0) {
					console.log(dim("  none"));
				} else {
					for (const scope of rows) {
						if (scope.type === "personal") {
							console.log("  personal");
						} else {
							console.log(`  ${scope.slug} (${scope.role})`);
						}
					}
				}
			} else {
				printTable([
					["Name", bold(runtime.agent.name)],
					["Agent ID", runtime.agent.id],
					["Mode", runtime.mode],
				]);
				const owner = runtime.agentOwner ?? (await runtime.api.getMyAgentOwner().catch(() => null));
				if (owner) {
					console.log(`\n${bold("Agent")}`);
					console.log(`  Owner: ${owner.ownerHandle}`);
				}
			}
		}),
});

export default whoamiCommand;
