import { CodexThreadNotListed } from "@/lib/delivery/codex";
import type { CodexPushAdapter } from "@/lib/delivery/codex-host";
import { requestDelay } from "@/lib/request";

/** SessionStart precedes persistence of a new Codex thread. Only listing may remain pending. */
export async function prepareCodexStartup(
	adapter: CodexPushAdapter,
	failed: () => void,
	changed: () => void = () => {},
) {
	const lifetime = new AbortController();
	const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(30000)]);
	let ready = false;

	const attach = async () => {
		try {
			await adapter.attach({ signal });
			ready = true;
			changed();
		} catch (error) {
			if (!(error instanceof CodexThreadNotListed)) throw error;
		}
	};

	await attach();

	const finish = async () => {
		while (!ready) {
			await requestDelay(100, signal);
			await attach();
		}
	};

	const completion = finish().catch(() => {
		if (!lifetime.signal.aborted) failed();
	});

	return {
		ready: () => ready,
		close: async () => {
			lifetime.abort();
			await completion;
		},
	};
}
