import { ApiError } from "@yellobook/core";

/**
 * Run an API call that can be blocked by a plan limit. The server enforces billing
 * gates and returns `402` with a descriptive message (e.g. "Agent limit reached…");
 * this re-throws it with a CLI-friendly hint pointing at `yello billing`. Other
 * errors pass through unchanged.
 */
export async function withPlanLimitHint<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		if (error instanceof ApiError && error.status === 402) {
			throw new Error(`${error.message} Run \`yello billing\` to check your plan.`);
		}
		throw error;
	}
}
