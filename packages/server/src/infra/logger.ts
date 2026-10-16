import { z } from "zod";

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

	if (process.env.NODE_ENV === "production") {
		const line = JSON.stringify({ level, message, time: new Date().toISOString(), ...fields });

		// One JSON object per line on the matching stream.
		if (level === "error") console.error(line);
		else if (level === "warn") console.warn(line);
		else console.log(line);

		return;
	}

	const suffix = fields && Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : "";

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
		// Driver/parser messages and the first stack line can contain complete input.
		const name = cause.constructor.name;
		let current = cause;

		for (let depth = 0; depth < 4; depth++) {
			const state = z.object({ code: z.string().regex(/^[0-9A-Z]{5}$/) }).safeParse(current);

			if (state.success) return { name, code: state.data.code };

			if (!(current.cause instanceof Error)) break;
			current = current.cause;
		}

		return { name, code: null };
	}

	return { name: "NonErrorThrown", code: null };
}
