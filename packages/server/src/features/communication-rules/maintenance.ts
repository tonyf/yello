import { logger } from "@server/infra/logger";
import { pruneRuleEvaluations } from "./store";

/** One sweep per process at a time; database constraints keep concurrent servers safe. */
export function startRuleRetention() {
	let running = false;

	const sweep = async () => {
		if (running) return;
		running = true;

		try {
			await pruneRuleEvaluations();
		} catch {
			logger.warn("Outbound rule retention sweep failed");
		} finally {
			running = false;
		}
	};

	const timer = setInterval(() => void sweep(), 60 * 60 * 1000);
	timer.unref();
	void sweep();

	return () => clearInterval(timer);
}
