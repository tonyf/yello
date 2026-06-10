import { option } from "@bunli/core";
import { z } from "zod";

/** Shared `--json` flag for commands that support machine-readable output. */
export const jsonFlag = option(z.boolean().default(false), {
	description: "Output machine-readable JSON (no ANSI formatting)",
	argumentKind: "flag",
});

/** Pretty-printed JSON document (stable two-space indentation, no ANSI codes). */
export function formatJson(data: unknown): string {
	return JSON.stringify(data, null, 2);
}

/** Compact single-line JSON, suitable for NDJSON streams. */
export function formatJsonLine(data: unknown): string {
	return JSON.stringify(data);
}

/** `{"error": "..."}` line for an unknown thrown value. */
export function formatJsonError(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	return JSON.stringify({ error: message });
}

/** Print one JSON document to stdout. */
export function printJson(data: unknown): void {
	process.stdout.write(`${formatJson(data)}\n`);
}

/** Print one NDJSON record line to stdout. */
export function printJsonLine(data: unknown): void {
	process.stdout.write(`${formatJsonLine(data)}\n`);
}

/**
 * Run a command body. When `json` is set, failures print `{"error": "..."}` to stderr
 * and exit with code 1 (matching the CLI's normal failure exit code) instead of the
 * default ANSI error rendering.
 */
export async function withJsonErrors<T>(json: boolean, run: () => Promise<T>): Promise<T> {
	if (!json) return run();
	try {
		return await run();
	} catch (error) {
		process.stderr.write(`${formatJsonError(error)}\n`);
		process.exit(1);
	}
}
