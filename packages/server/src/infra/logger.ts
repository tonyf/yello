/**
 * Minimal structured logger: JSON lines in production (for log aggregation),
 * human-readable in dev. Use instead of bare console.* in server code.
 */

type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function minLevel(): number {
	const configured = (process.env.LOG_LEVEL ?? "info").toLowerCase() as LogLevel;
	return LEVEL_ORDER[configured] ?? LEVEL_ORDER.info;
}

function emit(level: LogLevel, message: string, fields?: Record<string, unknown>) {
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
	debug: (message: string, fields?: Record<string, unknown>) => emit("debug", message, fields),
	info: (message: string, fields?: Record<string, unknown>) => emit("info", message, fields),
	warn: (message: string, fields?: Record<string, unknown>) => emit("warn", message, fields),
	error: (message: string, fields?: Record<string, unknown>) => emit("error", message, fields),
};

export function serializeError(error: unknown): Record<string, unknown> {
	if (error instanceof Error) {
		return { error: error.message, stack: error.stack, name: error.name };
	}
	return { error: String(error) };
}
