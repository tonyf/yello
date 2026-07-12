import { defineCommand } from "@bunli/core";
import { ApiError, type BillingSummary } from "@yellobook/core";
import { bold, brand, dim, printTable } from "../lib/format.js";
import { jsonDocument, runtimeMeta } from "../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../lib/json-output.js";
import { requireHumanRuntime } from "../lib/runtime.js";

function summaryLabel(summary: BillingSummary, orgName?: string) {
	if (summary.scope.type === "personal") return "Personal";
	return orgName ?? summary.scope.organizationId;
}

function printSummary(summary: BillingSummary, label: string) {
	console.log(`${bold(label)}`);
	if (!summary.enabled) {
		console.log(dim("  Billing is not enabled on this server — all plan limits are unlimited."));
		return;
	}
	if (!summary.available) {
		console.log(dim("  Billing is temporarily unavailable — try again shortly."));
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
}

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
			const scopes = await runtime.api.getMyScopes();
			const orgScopes = scopes.scopes.filter((scope) => scope.type === "organization");
			const personal = await runtime.api.getBillingSummary("personal");
			const orgSummaries: Array<{ scope: (typeof orgScopes)[number]; summary: BillingSummary }> = [];
			for (const scope of orgScopes) {
				try {
					orgSummaries.push({ scope, summary: await runtime.api.getBillingSummary(scope.id) });
				} catch (error) {
					if (error instanceof ApiError && error.status === 403) continue;
					throw error;
				}
			}

			if (flags.json) {
				printJson(
					jsonDocument(
						"billing",
						{
							summaries: [
								{ label: summaryLabel(personal), summary: personal },
								...orgSummaries.map(({ scope, summary }) => ({
									label: summaryLabel(summary, scope.name),
									scope,
									summary,
								})),
							],
						},
						runtimeMeta(runtime),
					),
				);
				return;
			}

			console.log(`${brand("▸ yello")} ${dim("billing")}\n`);
			printSummary(personal, summaryLabel(personal));
			for (const { scope, summary } of orgSummaries) {
				console.log();
				printSummary(summary, summaryLabel(summary, scope.name));
			}
			console.log(dim("\nChange your plan from the dashboard billing page."));
		}),
});

export default billingCommand;
