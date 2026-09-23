import { CliError } from "@/lib/json-output";
import { CodexAdapter } from "./codex";
import { CodexDesktopAdapter } from "./codex-desktop";
import { DeliveryFailure } from "./errors";
import type { NativeAdapter } from "./offer";

export type CodexEndpoint = { nativeSocket?: string; desktopSocket?: string };

export type CodexPushAdapter = CodexAdapter | CodexDesktopAdapter;

export const CODEX_DELIVERY_UNAVAILABLE = {
	code: "codex_delivery_unavailable",
	message:
		"Yello incoming delivery is unavailable: neither Codex App Server nor Desktop IPC can reach this task. Connect this task through an available native transport, then initialize Yello again. Your selected identity is preserved.",
};

export function requireCodexEndpoint(endpoint: CodexEndpoint) {
	if (!endpoint.nativeSocket && !endpoint.desktopSocket)
		throw new CliError(CODEX_DELIVERY_UNAVAILABLE.message, CODEX_DELIVERY_UNAVAILABLE.code);
}

export function codexPushAdapter(
	threadId: string,
	endpoint: CodexEndpoint,
	ended?: (reason: "thread/archived" | "thread/closed") => void,
	disconnected?: (failure: DeliveryFailure) => void,
): CodexPushAdapter {
	if (endpoint.nativeSocket && endpoint.desktopSocket)
		throw new DeliveryFailure("Choose one Codex delivery endpoint.", "invalid_arguments", "stop");

	if (endpoint.nativeSocket) return CodexAdapter.forSocket(threadId, endpoint.nativeSocket, ended, disconnected);

	if (endpoint.desktopSocket)
		return CodexDesktopAdapter.forSocket(
			threadId,
			endpoint.desktopSocket,
			() => ended?.("thread/archived"),
			disconnected,
		);

	throw new CliError(CODEX_DELIVERY_UNAVAILABLE.message, CODEX_DELIVERY_UNAVAILABLE.code);
}

export function isCodexPushAdapter(adapter: NativeAdapter): adapter is CodexPushAdapter {
	return adapter instanceof CodexAdapter || adapter instanceof CodexDesktopAdapter;
}

/** Persist the selected route across supervisor/worker restarts. */
export function codexEndpointArgs(endpoint: CodexEndpoint) {
	return [
		...(endpoint.nativeSocket === undefined ? [] : ["--native-socket", endpoint.nativeSocket]),
		...(endpoint.desktopSocket === undefined ? [] : ["--desktop-socket", endpoint.desktopSocket]),
	];
}
