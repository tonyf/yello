import { CliError } from "@/lib/json-output";

export class DeliveryFailure extends CliError {
	constructor(
		message: string,
		code: string,
		public readonly disposition: "retry" | "uncertain" | "stop",
		public readonly retryAfterMs = 0,
	) {
		super(message, code);
	}
}

export function failureDisposition(error: unknown): DeliveryFailure["disposition"] {
	if (error instanceof DeliveryFailure) return error.disposition;
	if (error instanceof TypeError) return "retry";
	if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) return "retry";
	if (error instanceof CliError && ["request_timeout", "codex_unavailable"].includes(error.code)) return "retry";
	return "stop";
}

export function retryDelay(attempt: number, minimum = 0, random = Math.random) {
	return Math.max(minimum, Math.min(30_000, 500 * 2 ** Math.min(attempt, 6)) * (0.75 + random() * 0.5));
}
