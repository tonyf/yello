import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { CodexAdapter, CodexThreadNotListed } from "@/lib/delivery/codex";
import { CodexDesktopAdapter } from "@/lib/delivery/codex-desktop";
import { CODEX_DELIVERY_UNAVAILABLE, codexEndpointArgs, type CodexEndpoint } from "@/lib/delivery/codex-host";
import { currentCliArguments } from "@/lib/delivery/runner";
import { CliError } from "@/lib/json-output";
import { childEnvironment } from "@/lib/paths";
import { requestDelay } from "@/lib/request";
import type { SessionContext } from "@/lib/session-context";
import { readSupervisor, supervisorIsLive, supervisorLeaseOwner } from "./codex-supervisor-state";
import type { HookHost } from "./input";
import {
	claudeHostPid,
	claudeHostRecordPath,
	claudeRegistrationPath,
	codexDaemonSocket,
	codexDesktopSocket,
	codexRegistrationPath,
	hermesRegistrationPath,
	piRegistrationPath,
	writeClaudeHostRecord,
} from "./native-paths";
import {
	type NativeRegistration,
	closeRegistration,
	readRegistration,
	registrationRequest,
	verifyRegistration,
} from "./registration";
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

	if (via === "pi") return piConnection(context, serverUrl);

	if (via === "hermes") return hermesConnection(context, serverUrl);

	return codexConnection(context, serverUrl, nativeSocket === undefined ? undefined : resolve(nativeSocket), signal);
}

async function hermesConnection(context: SessionContext, serverUrl: string): Promise<HostConnection> {
	const path = hermesRegistrationPath(context.key.slice(7));

	if (!existsSync(path))
		throw new CliError("Load the Yello Hermes plugin, then run /yello-reconnect.", "hermes_plugin_required");
	const registration = readRegistration(path);

	if (registration.via !== "hermes")
		throw new CliError("The native registration does not belong to Hermes.", "native_binding_mismatch");
	await verifyRegistration(registration, context.key, serverUrl);

	return { path, registration, owned: false };
}

/** Pi starts and stops its connector through extension lifecycle events. CLI commands only attach to it. */
async function piConnection(context: SessionContext, serverUrl: string): Promise<HostConnection> {
	const path = piRegistrationPath(context.key.slice(3));

	if (!existsSync(path))
		throw new CliError("Load the Yello pi extension, then run /yello-reconnect.", "pi_extension_required");
	const registration = readRegistration(path);

	if (registration.via !== "pi")
		throw new CliError("The native registration does not belong to pi.", "native_binding_mismatch");
	await verifyRegistration(registration, context.key, serverUrl);

	return { path, registration, owned: false };
}

/** Only the app server hosting this thread can accept its input; otherwise, try the next transport. */
export async function appServerHostsThread(threadId: string, socketPath: string, signal: AbortSignal) {
	if (!existsSync(socketPath)) return false;
	const adapter = CodexAdapter.forSocket(threadId, socketPath);

	try {
		await adapter.attach({ signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });

		return true;
	} catch (error) {
		// A thread that is loaded but not yet persisted is still hosted here.
		return error instanceof CodexThreadNotListed;
	} finally {
		await adapter.close();
	}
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
	let registration = readRegistration(path);

	if (registration.via !== "claude" || registration.hostPid !== hostPid)
		throw new CliError("The native registration does not match this Claude process.", "native_binding_mismatch");
	// A channel bound to an earlier conversation of this process is still the right channel; binding moves it.
	let status: Awaited<ReturnType<typeof registrationRequest>>;

	try {
		({ registration, status } = await claudeStatus(path, registration, context.key));
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw missing;
	}

	if (status.generation !== registration.generation || status.serverUrl !== serverUrl)
		throw new CliError("The native connector belongs to another server.", "native_binding_mismatch");

	return { path, registration, owned: false };
}

/** Selection can rotate authority when the status request refreshes the old binding. */
async function claudeStatus(path: string, registration: NativeRegistration, contextKey: string) {
	try {
		const status = await registrationRequest(registration, "status", registration.contextKey ?? contextKey);

		return { registration, status };
	} catch (error) {
		if (!(error instanceof CliError) || error.code !== "native_binding_rejected") throw error;
		const refreshed = rotatedRegistration(path, registration, error);
		const status = await registrationRequest(refreshed, "status", refreshed.contextKey ?? contextKey);

		return { registration: refreshed, status };
	}
}

/** Retry only rotated authority from the same host, context, and server. */
function rotatedRegistration(path: string, registration: NativeRegistration, error: CliError) {
	const refreshed = readRegistration(path);

	if (
		refreshed.generation === registration.generation ||
		refreshed.via !== registration.via ||
		refreshed.hostPid !== registration.hostPid ||
		refreshed.connectorPid !== registration.connectorPid ||
		refreshed.socket !== registration.socket ||
		refreshed.nativeSocket !== registration.nativeSocket ||
		refreshed.desktopSocket !== registration.desktopSocket ||
		refreshed.serverUrl !== registration.serverUrl ||
		refreshed.contextKey !== registration.contextKey
	)
		throw error;

	return refreshed;
}

/**
 * Codex hooks run inside the app server hosting the thread. When the default control socket
 * reaches that server, delivery pushes through it. Otherwise, try Desktop's existing owner,
 * then report unavailable delivery when no native route is available.
 * An explicit socket is never replaced by another route.
 */
async function codexConnection(
	context: SessionContext,
	serverUrl: string,
	explicitSocket: string | undefined,
	signal: AbortSignal,
) {
	const path = codexRegistrationPath(context.key.slice(6));
	await retireLegacySupervisor(path, context, serverUrl, explicitSocket, signal);
	const previousGeneration = existsSync(path) ? readRegistration(path).generation : undefined;

	if (existsSync(path)) {
		const existing = await savedConnection(path, context, serverUrl, explicitSocket, signal);

		if (existing) return existing;
	}

	const supervisor = () => {
		const state = readSupervisor(path);

		return (
			state &&
			state.contextKey === context.key &&
			state.serverUrl === serverUrl &&
			(state.nativeSocket || state.desktopSocket) &&
			(explicitSocket === undefined || state.nativeSocket === explicitSocket) &&
			supervisorIsLive(state)
		);
	};

	if (supervisor()) {
		const registration = await waitForReplacement(path, previousGeneration, () => !supervisor(), signal);
		await verifyRegistration(registration, context.key, serverUrl);

		return { path, registration, owned: false };
	}

	const endpoint = await codexTransportEndpoint(context.key.slice(6), explicitSocket, signal);
	const executable = currentCliArguments();

	const child = spawn(
		executable[0] ?? process.execPath,
		[
			...executable.slice(1),
			"hooks",
			"connect",
			"--supervise",
			"--context",
			context.key.slice(6),
			...codexEndpointArgs(endpoint),
			"--registration",
			path,
		],
		{ detached: true, stdio: "ignore", env: { ...childEnvironment(), YELLO_SERVER_URL: serverUrl } },
	);

	let failed = false;
	child.once("error", () => {
		failed = true;
	});
	child.once("exit", () => {
		failed = true;
	});

	try {
		const registration = await waitForReplacement(path, previousGeneration, () => failed && !supervisor(), signal);
		await verifyRegistration(registration, context.key, serverUrl);
		child.unref();

		return { path, registration, owned: true };
	} catch (error) {
		child.kill();
		throw error;
	}
}

/** Wait for recovery, then close through the authenticated worker; a recorded PID is never a shutdown authority. */
async function retireLegacySupervisor(
	path: string,
	context: SessionContext,
	serverUrl: string,
	explicitSocket: string | undefined,
	signal: AbortSignal,
) {
	const supervisor = readSupervisor(path);

	if (
		!supervisor ||
		supervisor.contextKey !== context.key ||
		supervisor.serverUrl !== serverUrl ||
		supervisor.nativeSocket ||
		supervisor.desktopSocket
	)
		return;

	const owner = supervisorLeaseOwner(path, supervisor);

	if (!owner) return;

	while (supervisorLeaseOwner(path, supervisor) === owner) {
		signal.throwIfAborted();

		if (existsSync(path)) {
			const connection = await savedConnection(path, context, serverUrl, explicitSocket, signal);

			if (connection) return;
		}

		await requestDelay(25, signal);
	}
}

/** Explicit app-server sockets stay pinned. Automatic discovery requires an actual task owner. */
export async function codexTransportEndpoint(
	threadId: string,
	explicitSocket: string | undefined,
	signal: AbortSignal,
): Promise<CodexEndpoint> {
	if (explicitSocket !== undefined) {
		signal.throwIfAborted();
		const unavailable = await socketIsUnavailable(explicitSocket);
		signal.throwIfAborted();

		if (unavailable)
			throw new CliError("Cannot connect to the Codex app-server. Is it running?", "codex_daemon_required");

		return { nativeSocket: explicitSocket };
	}

	const socket = codexDaemonSocket();

	if (await appServerHostsThread(threadId, socket, signal)) return { nativeSocket: socket };
	signal.throwIfAborted();
	const desktopSocket = codexDesktopSocket();

	if (!existsSync(desktopSocket))
		throw new CliError(CODEX_DELIVERY_UNAVAILABLE.message, CODEX_DELIVERY_UNAVAILABLE.code);
	const desktop = CodexDesktopAdapter.forSocket(threadId, desktopSocket);

	try {
		await desktop.attach({ signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });

		return { desktopSocket };
	} catch {
		signal.throwIfAborted();

		throw new CliError(CODEX_DELIVERY_UNAVAILABLE.message, CODEX_DELIVERY_UNAVAILABLE.code);
	} finally {
		await desktop.close();
	}
}

async function waitForReplacement(
	path: string,
	previousGeneration: string | undefined,
	failed: () => boolean,
	signal: AbortSignal,
): Promise<NativeRegistration> {
	while (true) {
		signal.throwIfAborted();

		if (failed())
			throw new CliError("Cannot attach to this thread through its Codex connection.", "native_connection_failed");

		if (existsSync(path)) {
			const candidate = readRegistration(path);

			// A crashed connector leaves its file behind. Wait for replacement authority.
			if (candidate.generation !== previousGeneration) return candidate;
		}

		await requestDelay(25, signal);
	}
}

function registrationUnavailable(cause: unknown) {
	if (!(cause instanceof Error) || !("code" in cause)) return false;

	return ["ENOENT", "ECONNREFUSED", "ConnectionRefused"].includes(String(cause.code));
}

/** A dead connector is replaced; a live one that belongs elsewhere is an error. */
async function savedConnection(
	path: string,
	context: SessionContext,
	serverUrl: string,
	explicitSocket: string | undefined,
	signal: AbortSignal,
) {
	let registration: NativeRegistration | undefined;

	try {
		registration = readRegistration(path);

		if (
			registration.via !== "codex" ||
			(explicitSocket !== undefined &&
				(registration.nativeSocket || registration.desktopSocket) &&
				registration.nativeSocket !== explicitSocket)
		)
			throw new CliError("The native registration does not match the configured host.", "native_binding_mismatch");

		try {
			await verifyRegistration(registration, context.key, serverUrl);
		} catch (error) {
			if (!(error instanceof CliError) || error.code !== "native_binding_rejected") throw error;
			registration = rotatedRegistration(path, registration, error);
			await verifyRegistration(registration, context.key, serverUrl);
		}

		// Retire an older CLI's hook connector before rediscovering a native route.
		if (!registration.nativeSocket && !registration.desktopSocket) {
			await retireLegacyConnection(path, registration, signal);

			return undefined;
		}

		return { path, registration, owned: false };
	} catch (error) {
		signal.throwIfAborted();

		const unavailable = registration
			? await socketIsUnavailable(registration.socket)
			: registrationUnavailable(error);

		if (!unavailable) throw error;

		return undefined;
	}
}

async function retireLegacyConnection(path: string, registration: NativeRegistration, signal: AbortSignal) {
	const supervisor = readSupervisor(path);

	const ownsSupervisor =
		supervisor?.contextKey === registration.contextKey && supervisor?.serverUrl === registration.serverUrl;

	const owner = ownsSupervisor ? supervisorLeaseOwner(path, supervisor) : undefined;

	try {
		await closeRegistration(registration);
	} catch (error) {
		// Shutdown may close the control socket before the HTTP response arrives.
		if (!(await socketIsUnavailable(registration.socket))) throw error;
	}

	while (
		!(await socketIsUnavailable(registration.socket)) ||
		(owner !== undefined && supervisor !== undefined && supervisorLeaseOwner(path, supervisor) === owner)
	)
		await requestDelay(25, signal);
}
