import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { currentCliArguments } from "@/lib/delivery/runner";
import { CliError } from "@/lib/json-output";
import { requestDelay } from "@/lib/request";
import type { SessionContext } from "@/lib/session-context";
import type { HookHost } from "./input";
import {
	claudeHostPid,
	claudeHostRecordPath,
	claudeRegistrationPath,
	codexDaemonSocket,
	codexRegistrationPath,
	writeClaudeHostRecord,
} from "./native-paths";
import { type NativeRegistration, readRegistration, registrationRequest, verifyRegistration } from "./registration";
import { socketIsUnavailable } from "./registration-file";

export type HostConnection = { path: string; registration: NativeRegistration; owned: boolean };

export async function connectionFor(
	context: SessionContext,
	via: HookHost,
	serverUrl: string,
	nativeSocket: string | undefined,
	signal: AbortSignal,
): Promise<HostConnection> {
	if (via === "claude") return claudeConnection(context, serverUrl, signal);
	return codexConnection(context, serverUrl, resolve(nativeSocket ?? codexDaemonSocket()), signal);
}

/** Claude Code launches the plugin channel once per Claude process; CLAUDE_PID names that process. */
async function claudeConnection(context: SessionContext, serverUrl: string, signal: AbortSignal) {
	const hostPid = claudeHostPid();
	const path = claudeRegistrationPath(hostPid);
	writeClaudeHostRecord(claudeHostRecordPath(hostPid), context.key);
	// The channel and the SessionStart hook start together at launch. Never wait for MCP initialization.
	const deadline = Date.now() + 10000;
	while (!existsSync(path) && Date.now() < deadline) await requestDelay(25, signal);
	const missing = new CliError(
		"The Yello plugin channel is not running in this Claude Code session.",
		"claude_channel_required",
	);
	if (!existsSync(path)) throw missing;
	const registration = readRegistration(path);
	if (registration.via !== "claude" || registration.hostPid !== hostPid)
		throw new CliError("The native registration does not match this Claude process.", "native_binding_mismatch");
	// A channel bound to an earlier conversation of this process is still the right channel; binding moves it.
	let status: Awaited<ReturnType<typeof registrationRequest>>;
	try {
		status = await registrationRequest(registration, "status", context.key);
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw missing;
	}
	if (status.generation !== registration.generation || status.serverUrl !== serverUrl)
		throw new CliError("The native connector belongs to another server.", "native_binding_mismatch");
	return { path, registration, owned: false };
}

/** Codex hooks run inside the app-server hosting the thread; the daemon's control socket reaches it. */
async function codexConnection(context: SessionContext, serverUrl: string, nativeSocket: string, signal: AbortSignal) {
	const path = codexRegistrationPath(context.key.slice(6));
	if (existsSync(path)) {
		const existing = await savedConnection(path, context, serverUrl, nativeSocket);
		if (existing) return existing;
	}
	if (!existsSync(nativeSocket))
		throw new CliError("Cannot connect to the Codex app-server. Is it running?", "codex_daemon_required");
	const executable = currentCliArguments();

	const child = spawn(
		executable[0] ?? process.execPath,
		[
			...executable.slice(1),
			"hooks",
			"connect",
			"--context",
			context.key.slice(6),
			"--native-socket",
			nativeSocket,
			"--registration",
			path,
		],
		{ detached: true, stdio: "ignore", env: { ...process.env, YELLO_SERVER_URL: serverUrl } },
	);

	let failed = false;
	child.once("error", () => {
		failed = true;
	});
	child.once("exit", () => {
		failed = true;
	});

	try {
		while (!existsSync(path)) {
			signal.throwIfAborted();

			if (failed)
				throw new CliError(
					"Cannot attach to this thread through the Codex app-server on its control socket.",
					"native_connection_failed",
				);
			await requestDelay(25, signal);
		}

		const registration = readRegistration(path);
		await verifyRegistration(registration, context.key, serverUrl);
		child.unref();

		return { path, registration, owned: true };
	} catch (error) {
		child.kill();
		throw error;
	}
}

function registrationUnavailable(cause: unknown) {
	if (!(cause instanceof Error) || !("code" in cause)) return false;

	return ["ENOENT", "ECONNREFUSED", "ConnectionRefused"].includes(String(cause.code));
}

/** A dead connector is replaced; a live one that belongs elsewhere is an error. */
async function savedConnection(path: string, context: SessionContext, serverUrl: string, nativeSocket: string) {
	let registration: NativeRegistration | undefined;

	try {
		registration = readRegistration(path);
		if (registration.via !== "codex" || registration.nativeSocket !== nativeSocket)
			throw new CliError("The native registration does not match the configured host.", "native_binding_mismatch");
		await verifyRegistration(registration, context.key, serverUrl);
		return { path, registration, owned: false };
	} catch (error) {
		const unavailable = registration
			? await socketIsUnavailable(registration.socket)
			: registrationUnavailable(error);

		if (!unavailable) throw error;

		return undefined;
	}
}
