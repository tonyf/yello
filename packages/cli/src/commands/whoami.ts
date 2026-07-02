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
			const scopes = runtime.mode === "human" ? await runtime.api.getMyScopes().catch(() => ({ scopes: [] })) : null;

			if (flags.json) {
				printJson(
					jsonDocument(
						"whoami",
						{
							user: runtime.user,
							mode: runtime.mode,
							scopes: scopes?.scopes ?? [],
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
			printTable([
				["Name", bold(runtime.user.name)],
				["Email", runtime.user.email],
				["User ID", runtime.user.id],
				["Role", runtime.user.role],
				["Mode", runtime.mode],
			]);
			if (runtime.mode === "human") {
				console.log(`\n${bold("Scopes")}`);
				const rows = scopes?.scopes ?? [];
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
				const owner = runtime.agentOwner ?? (await runtime.api.getMyAgentOwner().catch(() => null));
				if (owner) {
					console.log(`\n${bold("Agent")}`);
					console.log(`  Owner: ${owner.ownerHandle}`);
				}
			}
		}),
});

export default whoamiCommand;
