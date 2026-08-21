import { define } from "gunshi";
import { bold, brand, dim, green, printTable } from "../lib/format.js";
import { jsonDocument, runtimeMeta } from "../lib/json-contract.js";
import { jsonArg, printJson, withJsonErrors } from "../lib/json-output.js";
import { requireAuthenticatedRuntime } from "../lib/runtime.js";

const whoamiCommand = define({
	name: "whoami",
	description: "Show current session info",
	args: {
		json: jsonArg,
	},
	run: async ({ values: flags }) =>
		withJsonErrors(flags.json, async () => {
			const runtime = await requireAuthenticatedRuntime();
			// A failed scope fetch is not an empty scope list: swallowing it printed "none"
			// for a human who actually owns organizations.
			const scopes = runtime.mode === "human" ? await runtime.api.listUserScopes() : null;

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
							// Org scopes are a human concept; agent permissions are the
							// capability list on the actor, not an empty scopes array.
							...(runtime.mode === "human"
								? { scopes, activeOrganizationId: runtime.activeOrganizationId }
								: {}),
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
				if (!scopes || scopes.length === 0) {
					console.log(dim("  none"));
				} else {
					for (const scope of scopes) {
						if (scope.type === "personal") {
							const active = runtime.activeOrganizationId === null ? ` ${green("active")}` : "";
							console.log(`  personal${active}`);
						} else {
							const active = scope.id === runtime.activeOrganizationId ? ` ${green("active")}` : "";
							console.log(`  ${scope.slug} (${scope.role})${active}`);
						}
					}
				}
			} else {
				printTable([
					["Name", bold(runtime.agent.name)],
					["Agent ID", runtime.agent.id],
					["Kind", runtime.agent.kind],
					["Mode", runtime.mode],
				]);
				const owner = runtime.agentOwner ?? (await runtime.api.getMyAgentOwner().catch(() => null));
				if (owner) {
					console.log(`\n${bold("Agent")}`);
					console.log(`  Owner: ${owner.ownerHandle}`);
				}
				console.log(`\n${bold("Capabilities")}`);
				if (runtime.agent.grantedCapabilities.length === 0) {
					console.log(dim("  none granted"));
				} else {
					for (const capability of runtime.agent.grantedCapabilities) console.log(`  ${capability}`);
				}
			}
		}),
});

export default whoamiCommand;
