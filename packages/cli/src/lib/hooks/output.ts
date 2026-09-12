import type { StartupRecord } from "@/lib/agent-storage";
import { CliError } from "@/lib/json-output";
import { currentRecoveryCommand } from "@/lib/recovery-command";

export type StartupResult = {
	state: "ready" | "pending" | "needs_action" | "skipped";
	handle?: string;
	serverUrl?: string;
	action?: string;
	visibility?: string;
	directory?: string;
	askSharing?: boolean;
	askDelivery?: boolean;
	delivery?: { selection: { mode: string }; paused: boolean; revision: string; assignmentRevision: string };
};

export function hookOutput(result: StartupResult) {
	const identity =
		result.handle && result.serverUrl
			? ` This thread uses ${JSON.stringify(result.handle)} on ${result.serverUrl}.`
			: "";

	const connection =
		result.state === "ready"
			? " Its native connection is ready."
			: result.state === "pending"
				? " Its registered native connector is initializing."
				: "";

	const delivery = deliveryContext(result);
	const sharing = result.visibility ? ` Its Yello agent visibility is ${result.visibility}.` : "";

	const sharingChanges = result.visibility
		? " After a user-requested visibility change, ask whether to save it as this folder's default, using the command's directoryDefault question when present."
		: "";

	const question =
		result.askSharing && result.directory && result.serverUrl
			? ` No folder sharing default is saved for ${JSON.stringify(result.directory)}. Sharing setup is optional for an existing private same-owner exchange. If the user asked to continue an exchange or skip setup, keep the current visibility and continue without this question. Otherwise, first verify human authorization with ${currentRecoveryCommand(["whoami", "--no-pretty"], result.serverUrl)}. If unavailable, keep the current identity and visibility; offer ${currentRecoveryCommand(["login"], result.serverUrl)} only when the user wants to configure sharing. With human authorization, run ${currentRecoveryCommand(["agent", "visibility", "--no-pretty"], result.serverUrl)} to inspect available organizations, then use the host's native question tool to ask which Yello agent visibility to use: Private, Public to organization (only available organizations), Public, or Keep private and skip setup. Apply the user's choice using that same executable and environment, adding --visibility private, --visibility organization, or --visibility public (include --organization with the selected organization ID). If applying the choice fails, report that configuration was not changed and preserve messaging readiness. Only when returned, ask the directoryDefault question to offer saving it for all new chats started in this folder. Run its saveCommand only after the user chooses Yes. If questions are unavailable or dismissed, keep the agent private and leave the config unchanged. This setup question is offered once per chat.`
			: "";

	return {
		hookSpecificOutput: {
			hookEventName: "SessionStart",
			additionalContext: `Yello: ${result.state}.${identity}${connection}${delivery}${sharing}${question}${sharingChanges}${result.action ? ` ${result.action}` : ""}`,
		},
	};
}

const ACTIONS = new Map<string, string>(
	Object.entries({
		invalid_directory_config: "Fix this directory's .yello/config.json sharing settings, then resume the thread.",
		organization_not_found:
			"Check membership in the organization saved for this startup attempt, then resume the thread.",
		public_agent_limit_reached: "Free a public-agent slot before resuming this thread's saved startup attempt.",
		billing_unavailable:
			"Public-agent capacity could not be verified. Resume this thread to retry its saved attempt.",
		native_configuration_required: "Update the coding tool and its Yello plugin, then resume this thread.",
		claude_channel_required:
			"Enable the Yello plugin and start Claude Code with --dangerously-load-development-channels plugin:yello@yello so its channel can attach, then resume this session.",
		codex_daemon_required:
			"Cannot connect to the Codex App Server. With the official standalone installation, run codex remote-control start to enable remote control and start the background server, then codex --remote unix://. For manual setup without remote control, use codex app-server daemon start instead. Without the managed package, keep codex app-server --listen unix:// running in a separate terminal.",
		native_connection_failed:
			"Cannot attach to this thread through the Codex app-server on its control socket. Use a terminal Codex session on a supported version, then resume this thread.",
		startup_server_changed: "Restore this thread's original Yello server or explicitly select an identity.",
		missing_human_session: "Run yello login, then start or resume this thread.",
		unsupported_platform: "Run the native integration in WSL on Windows.",
		registration_outcome_unknown:
			"The saved registration has an uncertain outcome. Inspect the account before creating another identity.",
		provisioning_not_active:
			"The saved runtime needs attention. Resume its provisioning explicitly before retrying this hook.",
	}),
);

export function startupFailure(cause: unknown, signal: AbortSignal, verified: StartupRecord | null): StartupResult {
	const code = cause instanceof CliError ? cause.code : "";

	if (["assignment_changed", "startup_selection_exists"].includes(code))
		return { state: "skipped", action: "This thread's concurrent identity selection is preserved." };

	// Never render remote error text, even when a server uses a familiar local error code.
	return {
		state: "needs_action",
		handle: verified?.identity?.handle,
		serverUrl: verified?.serverUrl,
		action: signal.aborted
			? "Yello startup timed out. Resume this thread to retry its saved attempt."
			: (ACTIONS.get(code) ??
				"Yello setup could not be verified. Check the native connector and use yello agent status to inspect this thread before retrying."),
	};
}

function deliveryContext(result: StartupResult) {
	const delivery = result.delivery
		? ` Incoming delivery is ${deliveryDescription(result.delivery)}. Run yello delivery status to inspect per-chat readiness or recovery requirements.`
		: "";

	const deliveryQuestion =
		result.askDelivery && result.serverUrl && result.delivery
			? ` Use the host's native question tool to ask where to receive this persistent identity's messages: All chats, Specific peers, or Not now. Run ${currentRecoveryCommand(["delivery", "listen", "--assignment-revision", result.delivery.assignmentRevision, "--preference-revision", result.delivery.revision], result.serverUrl)} with --all, --peer for each selected immutable peer profile ID, or --not-now. Run delivery listen without arguments to list available peers first. If the question is unavailable or dismissed, leave delivery unconfigured. Do not choose for the user.`
			: "";

	return delivery + deliveryQuestion;
}

function deliveryDescription(delivery: NonNullable<StartupResult["delivery"]>) {
	if (delivery.paused) return "paused";

	if (delivery.selection.mode === "all") return "enabled for all current and future chats";

	if (delivery.selection.mode === "peers") return "enabled for the selected peers";

	return "awaiting your selection";
}
