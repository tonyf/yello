import type { StartupRecord } from "@/lib/agent-storage";
import { CliError } from "@/lib/json-output";

export type StartupResult = {
	state: "ready" | "pending" | "needs_action" | "skipped";
	handle?: string;
	serverUrl?: string;
	action?: string;
};
export function hookOutput(result: StartupResult) {
	const identity =
		result.handle && result.serverUrl
			? ` This thread uses ${JSON.stringify(result.handle)} on ${result.serverUrl}.`
			: "";
	const connection =
		result.state === "ready"
			? " Its native connection is ready. No chat delivery has started."
			: result.state === "pending"
				? " Its registered native connector is initializing."
				: "";
	return {
		hookSpecificOutput: {
			hookEventName: "SessionStart",
			additionalContext: `Yello: ${result.state}.${identity}${connection}${result.action ? ` ${result.action}` : ""}`,
		},
	};
}
const ACTIONS: Record<string, string> = {
	native_configuration_required: "Configure the native connector for this exact thread, then resume it.",
	native_connection_failed: "Check the native socket and supported host version, then resume this thread.",
	startup_server_changed: "Restore this thread's original Yello server or explicitly select an identity.",
	missing_human_session: "Run yello login, then start or resume this thread.",
	unsupported_platform: "Run the native integration in WSL on Windows.",
	registration_outcome_unknown:
		"The saved registration has an uncertain outcome. Inspect the account before creating another identity.",
	provisioning_not_active:
		"The saved runtime needs attention. Resume its provisioning explicitly before retrying this hook.",
};
export function startupFailure(error: unknown, signal: AbortSignal, verified: StartupRecord | null): StartupResult {
	const code = error instanceof CliError ? error.code : "";
	if (["assignment_changed", "startup_selection_exists"].includes(code))
		return { state: "skipped", action: "This thread's concurrent identity selection is preserved." };
	// Never render remote error text, even when a server uses a familiar local error code.
	return {
		state: "needs_action",
		handle: verified?.identity?.handle,
		serverUrl: verified?.serverUrl,
		action: signal.aborted
			? "Yello startup timed out. Resume this thread to retry its saved attempt."
			: (ACTIONS[code] ??
				"Yello setup could not be verified. Check the native connector and use yello agent status to inspect this thread before retrying."),
	};
}
