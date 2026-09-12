import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { currentCliArguments } from "@/lib/delivery/runner";
import { CliError } from "@/lib/json-output";
import { requestDelay } from "@/lib/request";
import type { SessionContext } from "@/lib/session-context";
import type { HookHost } from "./input";
import { type NativeRegistration, readRegistration, verifyRegistration } from "./registration";
import { socketIsUnavailable } from "./registration-file";

async function codexConnection(context: SessionContext, serverUrl: string, nativeSocket: string, signal: AbortSignal) {
	const directory = mkdtempSync(join(tmpdir(), "yello-native-"));
	const path = join(directory, "registration.json");
	const executable = currentCliArguments();

	const child = spawn(
		executable[0] ?? process.execPath,
		[
			...executable.slice(1),
			"hooks",
			"connect",
			"--via",
			"codex",
			"--context",
			context.key.slice(6),
			"--native-socket",
			resolve(nativeSocket),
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
					"Codex attachment failed. Check the exact thread socket and supported host version.",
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

export async function connectionFor(
	context: SessionContext,
	via: HookHost,
	serverUrl: string,
	record: { connection?: { registration: string; generation: string } } | null,
	nativeSocket: string | undefined,
	signal: AbortSignal,
) {
	const configured = process.env.YELLO_NATIVE_REGISTRATION?.trim() || undefined;
	const path = configured ?? record?.connection?.registration;

	if (path) {
		if (configured) await waitForHostRegistration(path, signal);

		const existing = await savedConnection(
			path,
			{ context, via, serverUrl, nativeSocket },
			!configured && !!nativeSocket,
		);

		if (existing) return existing;
	}

	if (via === "codex" && nativeSocket) return codexConnection(context, serverUrl, nativeSocket, signal);
	throw new CliError(
		via === "codex"
			? "Configure the app-server socket for this exact Codex thread."
			: "Configure a host-owned Yello MCP channel and share its private registration with this hook.",
		"native_configuration_required",
	);
}

function registrationUnavailable(cause: unknown) {
	if (!(cause instanceof Error) || !("code" in cause)) return false;

	return ["ENOENT", "ECONNREFUSED", "ConnectionRefused"].includes(String(cause.code));
}

function assertConfiguredHost(registration: NativeRegistration, via: HookHost, nativeSocket?: string) {
	if (registration.via !== via || (nativeSocket && registration.nativeSocket !== resolve(nativeSocket)))
		throw new CliError("The native registration does not match the configured host.", "native_binding_mismatch");
}

async function waitForHostRegistration(path: string, signal: AbortSignal) {
	// Hosts can spawn the hook and MCP process concurrently. This bounded wait never waits for MCP initialization.
	const deadline = Date.now() + 1000;

	while (!existsSync(path) && Date.now() < deadline) await requestDelay(25, signal);

	if (!existsSync(path))
		throw new CliError(
			"The configured host has not registered its native connector.",
			"native_configuration_required",
		);
}

async function savedConnection(
	path: string,
	expected: { context: SessionContext; via: HookHost; serverUrl: string; nativeSocket: string | undefined },
	canReconnect: boolean,
) {
	let registration: NativeRegistration | undefined;

	try {
		registration = readRegistration(path);
		assertConfiguredHost(registration, expected.via, expected.nativeSocket);

		try {
			await verifyRegistration(registration, expected.context.key, expected.serverUrl);
		} catch (error) {
			const refreshed = readRegistration(path);

			if (refreshed.generation === registration.generation) throw error;
			assertConfiguredHost(refreshed, expected.via, expected.nativeSocket);
			await verifyRegistration(refreshed, expected.context.key, expected.serverUrl);
			registration = refreshed;
		}

		return { path, registration, owned: false };
	} catch (error) {
		if (!canReconnect) throw error;

		const unavailable = registration
			? await socketIsUnavailable(registration.socket)
			: registrationUnavailable(error);

		if (!unavailable) throw error;

		return undefined;
	}
}
