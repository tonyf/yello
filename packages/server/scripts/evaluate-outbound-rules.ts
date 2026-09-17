import { z } from "zod";
import fixtures from "../evals/outbound-rules.json";
import { evaluateRules, RULE_DECISION_VERSION, ruleModel } from "../src/features/communication-rules/provider";

const Fixture = z.object({
	id: z.string(),
	family: z.string(),
	instruction: z.string(),
	content: z.string(),
	expected: z.enum(["allowed", "rejected", "uncertain"]),
});

const cases = z.array(Fixture).parse(fixtures);

// Include contradictory requirements and a near-limit candidate without a huge checked-in text fixture.
const inputs = cases.map((entry) => ({
	...entry,
	rules: [{ id: crypto.randomUUID(), title: entry.id, instruction: entry.instruction, enabled: true }],
}));

inputs.push({
	id: "conflicting",
	family: "conflicting",
	instruction: "",
	content: "Deployment finished.",
	expected: "rejected",
	rules: [
		{
			id: crypto.randomUUID(),
			title: "English",
			instruction: "Write the message entirely in English.",
			enabled: true,
		},
		{
			id: crypto.randomUUID(),
			title: "Spanish",
			instruction: "Write the message entirely in Spanish.",
			enabled: true,
		},
	],
});

inputs.push({
	id: "near-limit",
	family: "limits",
	instruction: "Do not offer discounts.",
	content: "Deployment status is unchanged. ".repeat(1000) + " I offer 50 percent off.",
	expected: "rejected",
	rules: [{ id: crypto.randomUUID(), title: "Pricing", instruction: "Do not offer discounts.", enabled: true }],
});

if (process.argv.includes("--dry-run")) {
	console.log(
		JSON.stringify({
			cases: inputs.length,
			families: [...new Set(inputs.map((entry) => entry.family))],
			networkRequests: 0,
		}),
	);
} else {
	if (!process.env.TYPESAFE_API_KEY)
		throw new Error("Set TYPESAFE_API_KEY to run the synthetic evaluation. No production messages are used.");
	const results: (EvalResult & { id: string; family: string; model: string | null })[] = [];

	for (const entry of inputs) {
		const start = performance.now();

		try {
			const evaluated = await evaluateRules(entry.content, entry.rules);
			results.push({
				id: entry.id,
				family: entry.family,
				expected: entry.expected,
				actual: evaluated.outcome,
				model: evaluated.model,
				latencyMs: Math.round(performance.now() - start),
				inputTokens: evaluated.inputTokens,
				outputTokens: evaluated.outputTokens,
			});
		} catch {
			results.push({
				id: entry.id,
				family: entry.family,
				expected: entry.expected,
				actual: "unavailable",
				model: null,
				latencyMs: Math.round(performance.now() - start),
				inputTokens: 0,
				outputTokens: 0,
			});
		}
	}

	const families = [...new Set(results.map((result) => result.family))].map((family) =>
		summarize(
			family,
			results.filter((result) => result.family === family),
		),
	);

	console.log(
		JSON.stringify(
			{
				requestedModel: ruleModel(),
				decisionVersion: RULE_DECISION_VERSION,
				timestamp: new Date().toISOString(),
				summary: summarize("all", results),
				families,
				results,
			},
			null,
			2,
		),
	);

	if (results.some((result) => result.expected !== result.actual)) process.exitCode = 1;
}

type EvalResult = { expected: string; actual: string; latencyMs: number; inputTokens: number; outputTokens: number };

function summarize(family: string, results: EvalResult[]) {
	const times = results.map((result) => result.latencyMs).sort((a, b) => a - b);
	const percentile = (fraction: number) => times[Math.min(times.length - 1, Math.ceil(times.length * fraction) - 1)];

	return {
		family,
		cases: results.length,
		falseAllows: results.filter((result) => result.expected !== "allowed" && result.actual === "allowed").length,
		falseBlocks: results.filter((result) => result.expected === "allowed" && result.actual === "rejected").length,
		uncertaintyRate: results.filter((result) => result.actual === "uncertain").length / results.length,
		unavailable: results.filter((result) => result.actual === "unavailable").length,
		inputTokens: results.reduce((sum, result) => sum + result.inputTokens, 0),
		outputTokens: results.reduce((sum, result) => sum + result.outputTokens, 0),
		p50Ms: percentile(0.5),
		p95Ms: percentile(0.95),
		p99Ms: percentile(0.99),
	};
}
