import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { CliError } from "@/lib/json-output";
import { acquireProcessLease } from "@/lib/process-lease";
import { type NativeRegistration, readRegistration } from "./registration";

async function assertStale(path: string) {
	if (!existsSync(path)) return null;
	const previous = readRegistration(path);
	const original = readFileSync(path, "utf8");

	if (await socketIsUnavailable(previous.socket)) return original;
	throw new CliError(
		"The configured registration still has a live or unverified owner.",
		"native_registration_in_use",
	);
}

export async function claimRegistration(path: string, registration: NativeRegistration) {
	const release = acquireProcessLease(
		`${path}.lock`,
		new CliError("The native registration has another owner.", "native_registration_in_use"),
	);

	const temporary = `${path}.${registration.generation}.tmp`;

	try {
		const previous = await assertStale(path);
		writeFileSync(temporary, JSON.stringify(registration), { mode: 0o600, flag: "wx" });

		if ((existsSync(path) ? readFileSync(path, "utf8") : null) !== previous)
			throw new CliError("The native registration changed during startup.", "native_registration_in_use");
		renameSync(temporary, path);

		return release;
	} catch (error) {
		release();
		throw error;
	} finally {
		if (existsSync(temporary)) unlinkSync(temporary);
	}
}

/** A refused or missing Unix socket proves there is no listener; timeouts and access errors do not. */
export function socketIsUnavailable(path: string): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = createConnection({ path });

		const finish = (unavailable: boolean) => {
			socket.destroy();
			resolve(unavailable);
		};

		socket.once("connect", () => finish(false));
		socket.once("error", (error: NodeJS.ErrnoException) =>
			finish(error.code === "ENOENT" || error.code === "ECONNREFUSED"),
		);
		socket.setTimeout(1000, () => finish(false));
	});
}

/** Caller holds the registration lease; a new generation revokes every copy of the old authority. */
export function updateRegistration(
	path: string,
	registration: NativeRegistration,
	change: Partial<Pick<NativeRegistration, "contextKey" | "generation" | "token">>,
) {
	if (readRegistration(path).generation !== registration.generation)
		throw new CliError("Native registration ownership changed.", "native_registration_in_use");
	const next = { ...registration, ...change };
	const temporary = `${path}.${next.generation}.tmp`;

	try {
		writeFileSync(temporary, JSON.stringify(next), { mode: 0o600, flag: "wx" });
		renameSync(temporary, path);
		Object.assign(registration, next);
	} finally {
		if (existsSync(temporary)) unlinkSync(temporary);
	}
}

export function rotatedAuthority() {
	return { generation: crypto.randomUUID(), token: crypto.randomUUID() + crypto.randomUUID() };
}

/** Written once a released session's delivery has closed; the SessionEnd worker waits for it. */
export function drainedMarker(registration: string, generation: string) {
	return `${registration}.${generation}.drained`;
}
