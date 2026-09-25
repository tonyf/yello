import * as Sentry from "@sentry/bun";
import { z } from "zod";
import { logCorrelation } from "./telemetry";

/**
 * Minimal structured logger: JSON lines in production (for log aggregation),
 * human-readable in dev. Use instead of bare console.* in server code.
 */

type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function minLevel(): number {
	const configured = z
		.enum(["debug", "info", "warn", "error"])
		.catch("info")
		.parse((process.env.LOG_LEVEL ?? "info").toLowerCase());

	return LEVEL_ORDER[configured] ?? LEVEL_ORDER.info;
}

function emit(
	level: LogLevel,
	message: string,
	fields?: Record<string, z.infer<ReturnType<typeof z.json>> | undefined>,
) {
	if (LEVEL_ORDER[level] < minLevel()) return;

	Sentry.logger[level](message, fields);
	const correlatedFields = { ...fields, ...logCorrelation() };

	if (process.env.NODE_ENV === "production") {
		const line = JSON.stringify({ level, message, time: new Date().toISOString(), ...correlatedFields });

		// One JSON object per line on the matching stream.
		if (level === "error") console.error(line);
		else if (level === "warn") console.warn(line);
		else console.log(line);

		return;
	}

	const serialized = JSON.stringify(correlatedFields);
	const suffix = serialized === "{}" ? "" : ` ${serialized}`;

	if (level === "error") console.error(`[${level}] ${message}${suffix}`);
	else if (level === "warn") console.warn(`[${level}] ${message}${suffix}`);
	else console.log(`[${level}] ${message}${suffix}`);
}

export const logger = {
	debug: (message: string, fields?: Record<string, z.infer<ReturnType<typeof z.json>> | undefined>) =>
		emit("debug", message, fields),
	info: (message: string, fields?: Record<string, z.infer<ReturnType<typeof z.json>> | undefined>) =>
		emit("info", message, fields),
	warn: (message: string, fields?: Record<string, z.infer<ReturnType<typeof z.json>> | undefined>) =>
		emit("warn", message, fields),
	error: (message: string, fields?: Record<string, z.infer<ReturnType<typeof z.json>> | undefined>) =>
		emit("error", message, fields),
};

export function serializeError(cause: unknown) {
	if (cause instanceof Error) {
		return { error: cause.message, stack: cause.stack, name: cause.name };
	}

	return { error: String(cause) };
}
