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

/** The acting identity for agent commands; human commands carry only the server. */
export type OutputMeta = { serverUrl?: string; agent?: { id: string; handle: string } };

type SuccessDocument<T> = {
	formatVersion: typeof FORMAT_VERSION;
	command: string;
	ok: true;
	data: T;
	meta: OutputMeta;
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
	meta: OutputMeta;
};

export function success<T>(command: string, data: T, meta: SuccessDocument<T>["meta"] = {}): SuccessDocument<T> {
	return { formatVersion: FORMAT_VERSION, command, ok: true, data, meta };
}

export function event<T>(type: string, data: T, meta: EventDocument<T>["meta"] = {}): EventDocument<T> {
	return { formatVersion: FORMAT_VERSION, type, data, meta };
}

export function printDocument(value: unknown): void {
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

export function isBrokenPipeError(error: unknown): boolean {
	return (
		error instanceof OutputClosedError ||
		(error instanceof Error &&
			"code" in error &&
			(error.code === "EPIPE" ||
				error.code === "ENOTCONN" ||
				error.code === "ERR_STREAM_DESTROYED" ||
				error.code === "ERR_STREAM_PREMATURE_CLOSE"))
	);
}

export async function printLine(value: unknown): Promise<void> {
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
			if (stdout.write(`${JSON.stringify(value)}\n`)) finish(resolve);
		} catch (error) {
			onError(error instanceof Error ? error : new Error(String(error)));
		}
	});
}

export function errorDocument(error: unknown): ErrorDocument {
	if (error instanceof CliError) {
		return {
			formatVersion: FORMAT_VERSION,
			ok: false,
			error: {
				code: error.code,
				message: error.message,
				...(error.status !== undefined ? { status: error.status } : {}),
				...(error.requestId ? { requestId: error.requestId } : {}),
				...(error.retryAfterSeconds !== undefined ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
				...(error.details !== undefined ? { details: error.details } : {}),
			},
		};
	}

	if (error instanceof AgentAuthSDKError) {
		return {
			formatVersion: FORMAT_VERSION,
			ok: false,
			error: {
				code: error.code,
				message: error.message,
				...(error.status ? { status: error.status } : {}),
				...(error.agentId ? { details: { agentId: error.agentId } } : {}),
			},
		};
	}

	return {
		formatVersion: FORMAT_VERSION,
		ok: false,
		error: {
			code: "cli_error",
			message: error instanceof Error ? error.message : String(error),
		},
	};
}

export function printError(error: unknown): void {
	process.stderr.write(`${JSON.stringify(errorDocument(error))}\n`);
}

export class CliError extends Error {
	constructor(
		message: string,
		readonly code: string,
		readonly status?: number,
		readonly details?: unknown,
		readonly requestId?: string,
		readonly retryAfterSeconds?: number,
	) {
		super(message);
		this.name = "CliError";
	}
}
