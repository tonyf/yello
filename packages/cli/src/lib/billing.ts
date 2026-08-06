import { ApiError } from "@yellobook/core";

/**
 * Run an API call that can be blocked by a plan limit. The server enforces billing
 * gates and returns `402` with a descriptive message (e.g. "Agent limit reached…");
 * this re-throws it with a hint pointing at the web billing page. Other
 * errors pass through unchanged.
 */
export async function withPlanLimitHint<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		if (error instanceof ApiError && error.status === 402) {
			throw new Error(`${error.message} Manage your plan from the dashboard billing page.`);
		}
		throw error;
	}
}
