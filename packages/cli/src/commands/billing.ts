import { defineCommand } from "@bunli/core";
import { bold, brand, dim, printTable } from "../lib/format.js";
import { jsonDocument, runtimeMeta } from "../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../lib/json-output.js";
import { requireHumanRuntime } from "../lib/runtime.js";

const billingCommand = defineCommand({
	name: "billing",
	description: "Show the account's plan, agent usage, and webhook entitlement",
	options: {
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			// Billing belongs to the human account owner; agents have no billing of their own.
			const runtime = await requireHumanRuntime();
			const summary = await runtime.api.getBillingSummary();

			if (flags.json) {
				printJson(
					jsonDocument(
						"billing",
						{
							organizationId: summary.organizationId,
							enabled: summary.enabled,
							available: summary.available,
							plan: summary.plan,
							agents: summary.agents,
							webhooks: summary.webhooks,
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${brand("▸ yello")} ${dim("billing")}\n`);

			if (!summary.enabled) {
				console.log(dim("Billing is not enabled on this server — all plan limits are unlimited."));
				return;
			}

			if (!summary.available) {
				// Configured but the live read failed (Autumn outage); don't print a
				// misleading Free/off summary — the gates fail open in the same outage.
				console.log(dim("Billing is temporarily unavailable — try again shortly."));
				return;
			}

			const planLabel = summary.plan?.name ?? summary.plan?.id ?? "Free";
			const agentsLabel = summary.agents
				? summary.agents.unlimited
					? `${summary.agents.used} / ∞`
					: `${summary.agents.used} / ${summary.agents.granted}`
				: "—";

			printTable([
				["Plan", bold(planLabel)],
				["Agents", agentsLabel],
				["Webhooks", summary.webhooks ? "enabled" : "off"],
			]);
			console.log(dim("\nChange your plan from the dashboard billing page."));
		}),
});

export default billingCommand;
