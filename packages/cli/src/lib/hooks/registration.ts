import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { z } from "zod";
import type { StartupRecord } from "@/lib/agent-storage";
import { CliError } from "@/lib/json-output";
import { requestScope } from "@/lib/request";
import type { NativeAttachment } from "./attachment";

export const NativeRegistration = z.object({
	version: z.literal(1),
	protocolVersion: z.literal(2).optional(),
	via: z.enum(["codex", "claude"]),
	contextKey: z.string(),
	serverUrl: z.string(),
	generation: z.string().uuid(),
	socket: z.string(),
	token: z.string().min(32),
	nativeSocket: z.string().optional(),
});

export type NativeRegistration = z.infer<typeof NativeRegistration>;

export function readRegistration(path: string): NativeRegistration {
	if (!isAbsolute(path))
		throw new CliError("Native registration requires an absolute path.", "native_registration_invalid");
	const stat = lstatSync(path);

	if (
		!stat.isFile() ||
		stat.isSymbolicLink() ||
		(stat.mode & 0o077) !== 0 ||
		(process.getuid && stat.uid !== process.getuid()) ||
		stat.size > 8192
	)
		throw new CliError(
			"Native registration must be a private file owned by this user.",
			"native_registration_invalid",
		);
	const value = NativeRegistration.parse(JSON.parse(readFileSync(path, "utf8")));

	if (!isAbsolute(value.socket))
		throw new CliError("Invalid native registration socket.", "native_registration_invalid");

	return value;
}

export async function registrationRequest(
	registration: NativeRegistration,
	action: "status" | "bind",
	payload?: StartupRecord | NativeAttachment,
) {
	const response = await fetch(`http://localhost/${action}`, {
		unix: registration.socket,
		method: "POST",
		headers: { authorization: `Bearer ${registration.token}`, "content-type": "application/json" },
		body: JSON.stringify({
			generation: registration.generation,
			contextKey: registration.contextKey,
			serverUrl: registration.serverUrl,
			payload,
		}),
		signal: AbortSignal.any([AbortSignal.timeout(2000), ...[requestScope.getStore()].filter((s) => s !== undefined)]),
	});

	if (!response.ok) {
		throw new CliError(
			"Native connector rejected the binding. Check its host configuration.",
			"native_binding_rejected",
		);
	}

	return z
		.object({
			generation: z.string(),
			contextKey: z.string(),
			serverUrl: z.string(),
			state: z.enum(["ready", "pending", "unbound"]),
			channelEnabled: z.boolean(),
		})
		.parse(await response.json());
}

export async function verifyRegistration(registration: NativeRegistration, contextKey: string, serverUrl: string) {
	if (registration.contextKey !== contextKey || registration.serverUrl !== serverUrl)
		throw new CliError("The native connector belongs to another thread or server.", "native_binding_mismatch");
	const result = await registrationRequest(registration, "status");

	if (
		result.generation !== registration.generation ||
		result.contextKey !== contextKey ||
		result.serverUrl !== serverUrl ||
		!result.channelEnabled
	)
		throw new CliError("Configure the matching native connector and enable its channel.", "native_binding_mismatch");

	return result;
}

export async function closeRegistration(registration: NativeRegistration) {
	await fetch("http://localhost/close", {
		unix: registration.socket,
		method: "POST",
		headers: { authorization: `Bearer ${registration.token}`, "content-type": "application/json" },
		body: JSON.stringify({
			generation: registration.generation,
			contextKey: registration.contextKey,
			serverUrl: registration.serverUrl,
		}),
		signal: AbortSignal.timeout(1000),
	});
}

export function matchesRegistration(
	value: { generation?: string; contextKey?: string; serverUrl?: string },
	expected: NativeRegistration,
) {
	return (
		value.generation === expected.generation &&
		value.contextKey === expected.contextKey &&
		value.serverUrl === expected.serverUrl
	);
}
