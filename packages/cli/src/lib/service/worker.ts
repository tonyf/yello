import { isTransientError } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import type { DeliveryStore } from "@/lib/service/store";

/** Retry unavailable transports and occupied leases; require repair for terminal validation failures. */
export function recordWorkerFailure(store: DeliveryStore, name: string, error: unknown) {
	const current = store.get(name);
	current.journal.lastError = error instanceof CliError ? error.code : "service_worker_failed";
	store.saveJournal(name, current.journal);
	if (
		error instanceof CliError &&
		!isTransientError(error) &&
		!["codex_unavailable", "codex_request_timeout", "codex_bridge_running"].includes(error.code)
	)
		store.setEnabled(name, false);
}
