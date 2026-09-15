import { CodexAdapter } from "./codex";
import { CodexDesktopAdapter } from "./codex-desktop";
import { DeliveryFailure } from "./errors";
import type { NativeAdapter } from "./offer";

export type CodexEndpoint = { nativeSocket?: string; desktopSocket?: string };

export type CodexPushAdapter = CodexAdapter | CodexDesktopAdapter;

export function codexPushAdapter(
	threadId: string,
	endpoint: CodexEndpoint,
	ended?: () => void,
	disconnected?: (failure: DeliveryFailure) => void,
): CodexPushAdapter | undefined {
	if (endpoint.nativeSocket && endpoint.desktopSocket)
		throw new DeliveryFailure("Choose one Codex delivery endpoint.", "invalid_arguments", "stop");

	if (endpoint.nativeSocket) return CodexAdapter.forSocket(threadId, endpoint.nativeSocket, ended, disconnected);

	if (endpoint.desktopSocket)
		return CodexDesktopAdapter.forSocket(threadId, endpoint.desktopSocket, ended, disconnected);

	return undefined;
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
