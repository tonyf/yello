import { CliError } from "@/lib/json-output";
import { RETRY_BASE_MS, RETRY_MAX_MS } from "./constants";

/**
 * `retry`: transient transport or native outage; the engine backs off and continues.
 * `stop`: the receiver is disabled with `needs_attention` until a person acts.
 */
export type Disposition = "retry" | "stop";

export class DeliveryFailure extends CliError {
	constructor(
		message: string,
		code: string,
		readonly disposition: Disposition,
		readonly retryAfterMs = 0,
	) {
		super(message, code);
	}
}

export const protocolFailure = (message: string) => new DeliveryFailure(message, "delivery_protocol_error", "stop");
export const transportFailure = (message: string, code = "delivery_disconnected") =>
	new DeliveryFailure(message, code, "retry");

/** Failures are classified where they occur; anything unclassified stops the receiver so bugs surface. */
export function disposition(error: unknown): Disposition {
	return error instanceof DeliveryFailure ? error.disposition : "stop";
}

export function failureCode(error: unknown) {
	return error instanceof CliError ? error.code : "delivery_failed";
}

export function failureMessage(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

export function retryDelay(attempt: number, minimum = 0, random = Math.random) {
	const base = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(attempt, 6));
	return Math.max(minimum, base * (0.75 + random() * 0.5));
}

/** Terminal source failures have two explicit recovery choices; transport and auth failures have neither. */
export const sourceRecovery = new Map<string, "forget" | "tail">([
	["source_unauthorized", "forget"],
	["source_missing", "forget"],
	["source_changed", "forget"],
	["source_rewound", "forget"],
	["source_gap", "tail"],
	["source_record_invalid", "tail"],
]);
