import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { FileAgentStorage } from "@/lib/agent-storage";
import { ClaudeAdapter } from "@/lib/delivery/claude";
import { CodexAdapter } from "@/lib/delivery/codex";
import { assertNativeDeliveryPlatform } from "@/lib/delivery/runner";
import { CliError } from "@/lib/json-output";
import { prepareCodexStartup } from "./codex-startup";
import { ConnectorBinding, connectorHandler } from "./connector-binding";
import type { HookHost } from "./input";
import { type NativeRegistration, readRegistration } from "./registration";
import { claimRegistration } from "./registration-file";

export type ConnectorOptions = {
	via: HookHost;
	contextKey: string;
	serverUrl: string;
	registration: string;
	nativeSocket?: string;
	channelEnabled?: boolean;
};
function privateDirectory(path: string) {
	mkdirSync(path, { recursive: true, mode: 0o700 });
	const stat = lstatSync(path);
	if (
		!stat.isDirectory() ||
		stat.isSymbolicLink() ||
		(stat.mode & 0o077) !== 0 ||
		(process.getuid && stat.uid !== process.getuid())
	)
		throw new CliError("Use a private directory for native connection registration.", "native_registration_invalid");
}
export async function runConnector(options: ConnectorOptions, transport?: Transport) {
	assertNativeDeliveryPlatform();
	if (!isAbsolute(options.registration)) throw new CliError("Use an absolute registration path.", "invalid_arguments");
	const directory = dirname(options.registration);
	privateDirectory(directory);
	let closed = false;
	let finish: () => void = () => {};
	const stopped = new Promise<void>((resolve) => {
		finish = resolve;
	});
	const stop = () => {
		closed = true;
		finish();
	};

	const adapter =
		options.via === "codex"
			? CodexAdapter.forSocket(options.contextKey.slice(6), options.nativeSocket ?? "", stop, stop)
			: new ClaudeAdapter({ read: noChat, acknowledge: noChat, closed: stop });
	// Unix socket paths on macOS have a much smaller limit than configuration paths.
	const socketDirectory = mkdtempSync(join(process.platform === "darwin" ? "/tmp" : tmpdir(), "yello-native-socket-"));
	const registration: NativeRegistration = {
		version: 1,
		via: options.via,
		contextKey: options.contextKey,
		serverUrl: options.serverUrl,
		generation: crypto.randomUUID(),
		socket: join(socketDirectory, "control.sock"),
		token: crypto.randomUUID() + crypto.randomUUID(),
		nativeSocket: options.nativeSocket,
	};
	const binding = new ConnectorBinding(new FileAgentStorage(), registration, options.registration);
	const channelEnabled = options.via === "codex" || options.channelEnabled === true;
	let server: Bun.Server<undefined> | undefined;
	let registered = false;
	let releaseRegistration: (() => void) | undefined;
	let codex: Awaited<ReturnType<typeof prepareCodexStartup>> | undefined;
	const unboundDeadline = Date.now() + 60000;
	const timer = setInterval(() => {
		try {
			binding.assertCurrent();
			if (options.via === "codex" && !binding.selected && Date.now() > unboundDeadline) stop();
		} catch {
			stop();
		}
	}, 500);
	process.once("SIGTERM", stop);
	process.once("SIGINT", stop);
	try {
		if (adapter instanceof CodexAdapter) codex = await prepareCodexStartup(adapter, stop);
		server = Bun.serve({
			unix: registration.socket,
			maxRequestBodySize: 16384,
			fetch: connectorHandler(registration, binding, {
				closed: () => closed,
				initialized: () =>
					adapter instanceof CodexAdapter ? Promise.resolve(codex?.ready() === true && !closed) : adapter.ready(),
				channelEnabled,
				stop,
			}),
		});
		chmodSync(registration.socket, 0o600);
		if (closed) throw new CliError("Native connection closed before registration.", "native_connection_failed");
		releaseRegistration = await claimRegistration(options.registration, registration);
		registered = true;
		if (adapter instanceof ClaudeAdapter) {
			const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
			await adapter.attach(transport ?? new StdioServerTransport());
		}
		await stopped;
	} finally {
		clearInterval(timer);
		process.off("SIGTERM", stop);
		process.off("SIGINT", stop);
		server?.stop(true);
		await codex?.close();
		await adapter.close();
		rmSync(socketDirectory, { recursive: true, force: true });
		removeRegistration(options.registration, registration.generation, registered);
		releaseRegistration?.();
	}
}

async function noChat() {
	throw new CliError("No chat is selected for this native connection.", "chat_not_selected");
}

function removeRegistration(path: string, generation: string, registered: boolean) {
	if (!registered) return;
	try {
		if (readRegistration(path).generation === generation) unlinkSync(path);
	} catch {
		/* Host may have removed its registration. */
	}
}
