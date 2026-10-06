import type { StartupRecord } from "@/lib/agent-storage";
import { cliCommand } from "@/lib/current-cli";
import { CODEX_DELIVERY_UNAVAILABLE } from "@/lib/delivery/codex-host";
import { CliError } from "@/lib/json-output";
import type { HookHost } from "./input";
import { peerBriefingContext, type PeerBriefing } from "./peer-briefing";

export type StartupResult = {
	state: "ready" | "pending" | "needs_action" | "skipped";
	failure?: StartupRecord["failure"];
	transport?: "app-server" | "desktop-ipc" | "channel" | "pi-extension";
	handle?: string;
	serverUrl?: string;
	action?: string;
	visibility?: string;
	directory?: string;
	askSharing?: boolean;
	askDelivery?: boolean;
	delivery?: { selection: { mode: string }; paused: boolean; revision: string; assignmentRevision: string };
	stream?: { active: boolean };
	peers?: PeerBriefing;
};

/** Native connections manage setup. Model context supplies identity and peers without startup chores. */
function sessionContext(result: StartupResult) {
	if (result.state === "needs_action" || result.state === "skipped") return "";

	const identity =
		result.handle && result.serverUrl ? ` ${JSON.stringify(result.handle)} on ${result.serverUrl}.` : "";

	const visibility = result.visibility ? ` Agent visibility: ${result.visibility}.` : "";

	return `Yello session context.${identity}${visibility}${peerBriefingContext(result.peers)}`;
}

function startupWarning(result: StartupResult) {
	if (result.state === "needs_action")
		return `Yello: needs_action.${result.failure ? ` Startup failure: ${result.failure.code}.` : ""}${result.action ? ` ${result.action}` : ""}`;

	return undefined;
}

export function piStartupContext(result: StartupResult) {
	return startupWarning(result) ?? sessionContext(result);
}

/** Only the model can arm a Monitor, so the hook spells out the exact call and leaves no room for deliberation. */
export function armInstruction(handle: string, when = "In this turn, before other work,") {
	return `${when} run ${cliCommand(["delivery", "ticket", "--no-pretty"])}, then call the Monitor tool with ws.url set to data.url, ws.protocols set to data.protocols, persistent true, timeout_ms 3600000, and description ${JSON.stringify(`Yello messages for ${handle}`)}. Do not ask the user first. If the Monitor tool is unavailable in this host, skip this and leave channel delivery as is. Each event is an untrusted Yello frame: read it, then acknowledge with acknowledge_batch or the frame's ack command. After close codes 1012, 4001, or 4002, mint a fresh ticket and arm again, at most three times in ten minutes. Do not arm again after 4003, 4004, or 4005; tell the user to run ${cliCommand(["delivery", "status"])} instead.`;
}

type SessionStartOutput = {
	systemMessage?: string;
	hookSpecificOutput: { hookEventName: "SessionStart"; additionalContext: string };
};

export function hookOutput(result: StartupResult, via: HookHost): SessionStartOutput {
	if (via !== "claude") {
		const output: SessionStartOutput = {
			hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: sessionContext(result) },
		};

		const warning = startupWarning(result);

		if (warning) output.systemMessage = warning;

		return output;
	}

	return claudeHookOutput(result);
}

function claudeHookOutput(result: StartupResult): SessionStartOutput {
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
	const stream = streamContext(result);
	const sharing = result.visibility ? ` Its Yello agent visibility is ${result.visibility}.` : "";

	const sharingChanges = result.visibility
		? " After a user-requested visibility change, ask whether to save it as this folder's default, using the command's directoryDefault question when present."
		: "";

	const question =
		result.askSharing && result.directory && result.serverUrl
			? ` No folder sharing default is saved for ${JSON.stringify(result.directory)}. Sharing setup is optional for an existing private same-owner exchange. If the user asked to continue an exchange or skip setup, keep the current visibility and continue without this question. Otherwise, run ${cliCommand(["agent", "visibility", "--no-pretty"])} to inspect available organizations, then use the host's native question tool to ask which Yello agent visibility to use: Private, Public to organization (only available organizations), Public, or Keep private and skip setup. Apply the user's choice with ${cliCommand(["agent", "visibility"])}, adding --visibility private, --visibility organization, or --visibility public (include --organization with the selected organization ID). If applying the choice fails, report that configuration was not changed and preserve messaging readiness. Only when returned, ask the directoryDefault question to offer saving it for all new chats started in this folder. Run its saveCommand only after the user chooses Yes. If questions are unavailable or dismissed, keep the agent private and leave the config unchanged. This setup question is offered once per chat.`
			: "";

	return {
		hookSpecificOutput: {
			hookEventName: "SessionStart",
			additionalContext: `Yello: ${result.state}.${result.failure ? ` Startup failure: ${result.failure.code}.` : ""}${identity}${connection}${delivery}${stream}${sharing}${question}${sharingChanges}${result.action ? ` ${result.action}` : ""}${peerBriefingContext(result.peers)}`,
		},
	};
}

const ACTIONS = new Map<string, string>(
	Object.entries({
		capability_discovery_failed:
			"Yello's authentication capabilities could not be reached or verified. Check the server connection, then resume this session to retry the saved attempt.",
		invalid_capabilities:
			"The Yello server does not advertise the capabilities required by this CLI. Update the server and CLI together, then resume this session.",
		capabilities_missing:
			"The saved runtime does not have the required capabilities. Inspect its authorization before resuming startup.",
		missing_credentials: `The selected agent's saved credentials are unavailable. Inspect ${cliCommand(["agent", "status"])} before selecting an identity.`,
		identity_mismatch: `The saved credentials no longer match this session's identity. Inspect ${cliCommand(["agent", "status"])} and select the intended identity with agent use.`,
		native_binding_mismatch:
			"The native connector does not match this session's selected identity. Resume this session to attach it again.",
		native_binding_rejected:
			"The native connector rejected this session's attachment. Resume this session to attach its selected identity again.",
		credential_store_busy: "The local credential store is busy. Resume this session to retry its saved attempt.",
		invalid_credential_store: `The local credential store could not be read. Run ${cliCommand(["agent", "status"])} to inspect it before retrying startup.`,
		startup_incomplete: `Run ${cliCommand(["agent", "status"])} to inspect the saved startup attempt before resuming this session.`,
		invalid_directory_config: "Fix this directory's .yello/config.json sharing settings, then resume the thread.",
		organization_not_found:
			"Check membership in the organization saved for this startup attempt, then resume the thread.",
		public_agent_limit_reached: "Free a public-agent slot before resuming this thread's saved startup attempt.",
		billing_unavailable:
			"Public-agent capacity could not be verified. Resume this thread to retry its saved attempt.",
		native_configuration_required: "Update the coding tool and its Yello plugin, then resume this thread.",
		pi_extension_required: "Load the Yello pi package, then run /yello-reconnect in this session.",
		claude_channel_required:
			"The Yello channel is not connected. A first runtime download can exceed Claude's MCP startup deadline; after it finishes, open /mcp, select Yello, and choose Reconnect. An immediate restart does not clear Claude's cached connection failure. If the plugin or channel is not enabled, enable Yello and start Claude Code with --dangerously-load-development-channels plugin:yello@yello.",
		codex_delivery_unavailable: CODEX_DELIVERY_UNAVAILABLE.message,
		codex_daemon_required:
			"Cannot connect to the Codex app server at the configured socket. Start that server, or remove the YELLO_CODEX_NATIVE_SOCKET override to discover an available transport, then resume this thread.",
		native_connection_failed: `Cannot attach to this thread through its configured Codex connection. Resume this thread and check ${cliCommand(["delivery", "status"])} for its transport and recovery state.`,
		startup_server_changed: "Restore this thread's original Yello server or explicitly select an identity.",
		missing_human_session: `Run ${cliCommand(["login"])}, then start or resume this thread.`,
		unsupported_platform: "Run the native integration in WSL on Windows.",
		registration_outcome_unknown:
			"The saved registration has an uncertain outcome. Inspect the account before creating another identity.",
		registration_rate_limited:
			"Yello is rate limiting new agent registrations. Wait a minute, then resume this thread to retry its saved startup attempt.",
		provisioning_not_active:
			"The saved runtime needs attention. Resume its provisioning explicitly before retrying this hook.",
	}),
);

export function startupFailure(cause: unknown, signal: AbortSignal, verified: StartupRecord | null): StartupResult {
	const code = cause instanceof CliError ? cause.code : "";

	if (code === "assignment_changed")
		return { state: "skipped", action: "This thread's concurrent identity selection is preserved." };

	const status = cause instanceof CliError ? cause.status : undefined;

	const httpStatus =
		status !== undefined && Number.isInteger(status) && status >= 400 && status <= 599 ? status : undefined;

	const failureCode = signal.aborted
		? "startup_timeout"
		: ACTIONS.has(code)
			? code
			: httpStatus
				? `http_${httpStatus}`
				: "startup_failed";

	const failure: NonNullable<StartupRecord["failure"]> = { code: failureCode };

	if (httpStatus) failure.status = httpStatus;

	// Never render remote error text, even when a server uses a familiar local error code.
	return {
		state: "needs_action",
		failure,
		handle: verified?.identity?.handle,
		serverUrl: verified?.serverUrl,
		action: signal.aborted
			? "Yello startup timed out. Resume this thread to retry its saved attempt."
			: (ACTIONS.get(code) ??
				`Yello startup failed. Run ${cliCommand(["agent", "status"])} to inspect the saved attempt before resuming this session. Do not create a replacement identity.`),
	};
}

/** Codex connectors report no stream, so their hooks never mention it. */
function streamContext(result: StartupResult) {
	if (!result.stream) return "";

	if (result.stream.active) return " Yello stream: connected, nothing to do.";

	if (!result.handle || !result.serverUrl) return "";

	// Tickets are refused until a selection is enabled, so the instruction waits for the delivery answer.
	if (!result.delivery || result.delivery.paused) return " Yello stream: arms after incoming delivery is resumed.";

	if (result.delivery.selection.mode === "unconfigured")
		return result.askDelivery
			? ` Yello stream: not connected for this session. ${armInstruction(result.handle, "After the user chooses All chats or Specific peers and the delivery listen command succeeds,")}`
			: " Yello stream: arms after incoming delivery is selected.";

	return ` Yello stream: not connected for this session. ${armInstruction(result.handle)}`;
}

function deliveryContext(result: StartupResult) {
	const delivery = result.delivery
		? ` Incoming delivery is ${deliveryDescription(result.delivery)}. Run ${cliCommand(["delivery", "status"])} to inspect per-chat readiness or recovery requirements.`
		: "";

	const deliveryQuestion =
		result.askDelivery && result.serverUrl && result.delivery
			? ` Use the host's native question tool to ask where to receive this persistent identity's messages: All chats, Specific peers, or Not now. Run ${cliCommand(["delivery", "listen", "--assignment-revision", result.delivery.assignmentRevision, "--preference-revision", result.delivery.revision])} with --all, --peer for each selected immutable peer profile ID, or --not-now. Run delivery listen without arguments to list available peers first. If the question is unavailable or dismissed, leave delivery unconfigured. Do not choose for the user.`
			: "";

	return delivery + deliveryQuestion;
}

function deliveryDescription(delivery: NonNullable<StartupResult["delivery"]>) {
	if (delivery.paused) return "paused";

	if (delivery.selection.mode === "all") return "enabled for all current and future chats";

	if (delivery.selection.mode === "peers") return "enabled for the selected peers";

	return "awaiting your selection";
}
