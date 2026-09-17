export type EvalResult = {
	expected: "allowed" | "rejected" | "uncertain";
	actual: "allowed" | "rejected" | "uncertain" | "unavailable";
	latencyMs: number;
	inputTokens: number;
	outputTokens: number;
};

export function summarize(family: string, results: EvalResult[]) {
	const times = results.map((result) => result.latencyMs).sort((a, b) => a - b);
	const percentile = (fraction: number) => times[Math.min(times.length - 1, Math.ceil(times.length * fraction) - 1)];

	return {
		family,
		cases: results.length,
		labelMismatches: results.filter((result) => result.expected !== result.actual).length,
		falseAllows: results.filter((result) => result.expected !== "allowed" && result.actual === "allowed").length,
		// Uncertainty and outages also prevent sending an otherwise allowed message.
		falseBlocks: results.filter((result) => result.expected === "allowed" && result.actual !== "allowed").length,
		uncertaintyRate: results.filter((result) => result.actual === "uncertain").length / results.length,
		unavailable: results.filter((result) => result.actual === "unavailable").length,
		inputTokens: results.reduce((sum, result) => sum + result.inputTokens, 0),
		outputTokens: results.reduce((sum, result) => sum + result.outputTokens, 0),
		p50Ms: percentile(0.5),
		p95Ms: percentile(0.95),
		p99Ms: percentile(0.99),
	};
}
