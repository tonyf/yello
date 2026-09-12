import { AgentAuthSDKError } from "@auth/agent";
import type { ArgSchema } from "gunshi";
import { getAgentProfile } from "gunshi/agent";

export const FORMAT_VERSION = 2 as const;

const prettyByDefault = !getAgentProfile().isAgent;

/** Agents default to JSON; other callers default to human-readable output. */
export const prettyArg = {
	type: "boolean",
	negatable: true,
	description: "Render human-readable output instead of compact JSON",
	default: prettyByDefault,
} as const satisfies ArgSchema;

/** Resolve the same output default before Gunshi has built a command context. */
export function prefersPrettyOutput(argv: string[]): boolean {
	const end = argv.indexOf("--");
	let pretty = prettyByDefault;

	for (const arg of argv.slice(0, end < 0 ? argv.length : end)) {
		if (arg === "--pretty") pretty = true;
		else if (arg === "--no-pretty") pretty = false;
	}

	return pretty;
}

type SuccessDocument<T> = {
	formatVersion: typeof FORMAT_VERSION;
	command: string;
	ok: true;
	data: T;
	meta: { serverUrl?: string; agentId?: string };
};

type ErrorDocument = {
	formatVersion: typeof FORMAT_VERSION;
	ok: false;
	error: {
		code: string;
		message: string;
		status?: number;
		requestId?: string;
		retryAfterSeconds?: number;
		details?: unknown;
	};
};

type EventDocument<T> = {
	formatVersion: typeof FORMAT_VERSION;
	type: string;
	data: T;
	meta: { serverUrl?: string; agentId?: string };
};

export function success<T>(command: string, data: T, meta: SuccessDocument<T>["meta"] = {}): SuccessDocument<T> {
	return { formatVersion: FORMAT_VERSION, command, ok: true, data, meta };
}

export function event<T>(type: string, data: T, meta: EventDocument<T>["meta"] = {}): EventDocument<T> {
	return { formatVersion: FORMAT_VERSION, type, data, meta };
}

export function printDocument<T>(value: T): void {
	process.stdout.write(`${JSON.stringify(value)}\n`);
}

export function printSuccess<T>(command: string, data: T, meta: SuccessDocument<T>["meta"] = {}): void {
	printDocument(success(command, data, meta));
}

export class OutputClosedError extends Error {
	constructor() {
		super("Standard output closed");
		this.name = "OutputClosedError";
	}
}

export function isBrokenPipeError(cause: unknown): boolean {
	return (
		cause instanceof OutputClosedError ||
		(cause instanceof Error &&
			"code" in cause &&
			(cause.code === "EPIPE" ||
				cause.code === "ENOTCONN" ||
				cause.code === "ERR_STREAM_DESTROYED" ||
				cause.code === "ERR_STREAM_PREMATURE_CLOSE"))
	);
}

export async function printLine<T>(value: T): Promise<void> {
	return printTextLine(JSON.stringify(value));
}

export async function printTextLine(value: string): Promise<void> {
	const stdout = process.stdout;

	if (stdout.destroyed || stdout.writableEnded) throw new OutputClosedError();
	await new Promise<void>((resolve, reject) => {
		let settled = false;

		const cleanup = () => {
			stdout.removeListener("drain", onDrain);
			stdout.removeListener("error", onError);
			stdout.removeListener("close", onClose);
		};

		const finish = (result: () => void) => {
			if (settled) return;
			settled = true;
			cleanup();
			result();
		};

		const onDrain = () => finish(resolve);
		const onClose = () => finish(() => reject(new OutputClosedError()));

		const onError = (error: Error) =>
			finish(() => reject(isBrokenPipeError(error) ? new OutputClosedError() : error));

		stdout.once("drain", onDrain);
		stdout.once("error", onError);
		stdout.once("close", onClose);

		try {
			if (stdout.write(`${value}\n`)) finish(resolve);
		} catch (error) {
			onError(error instanceof Error ? error : new Error(String(error)));
		}
	});
}

export function errorDocument(cause: unknown): ErrorDocument {
	if (cause instanceof CliError) {
		const error: ErrorDocument["error"] = { code: cause.code, message: cause.message };

		if (cause.status !== undefined) error.status = cause.status;

		if (cause.requestId) error.requestId = cause.requestId;

		if (cause.retryAfterSeconds !== undefined) error.retryAfterSeconds = cause.retryAfterSeconds;

		if (cause.details !== undefined) error.details = cause.details;

		return { formatVersion: FORMAT_VERSION, ok: false, error };
	}

	if (cause instanceof AgentAuthSDKError) {
		const error: ErrorDocument["error"] = { code: cause.code, message: cause.message };

		if (cause.status) error.status = cause.status;

		if (cause.agentId) error.details = { agentId: cause.agentId };

		return { formatVersion: FORMAT_VERSION, ok: false, error };
	}

	return {
		formatVersion: FORMAT_VERSION,
		ok: false,
		error: {
			code: "cli_error",
			message: cause instanceof Error ? cause.message : String(cause),
		},
	};
}

export function printError(cause: unknown): void {
	process.stderr.write(`${JSON.stringify(errorDocument(cause))}\n`);
}

export class CliError extends Error {
	readonly details: unknown;

	constructor(
		message: string,
		readonly code: string,
		readonly status?: number,
		cause?: unknown,
		readonly requestId?: string,
		readonly retryAfterSeconds?: number,
	) {
		super(message);
		this.name = "CliError";
		this.details = cause;
	}
}
