import { CliError } from "@/lib/json-output";
export type Disposition = "retry" | "stop" | "uncertain";
export const FAILURE_DISPOSITIONS = {
	delivery_disconnected: "retry",
	delivery_reconnect: "retry",
	delivery_unavailable: "retry",
	request_timeout: "retry",
	journal_busy: "retry",
	receiver_queue_full: "retry",
	routes_changed: "retry",
	source_disconnected: "retry",
	codex_unavailable: "retry",
	"-32001": "retry",
	delivery_unauthorized: "stop",
	delivery_forbidden: "stop",
	delivery_capacity_exceeded: "stop",
	stream_contract_violation: "stop",
	stream_frame_too_large: "stop",
	source_unauthorized: "stop",
	source_missing: "stop",
	source_changed: "stop",
	source_rewound: "stop",
	source_gap: "stop",
	source_record_invalid: "stop",
	position_unsupported: "stop",
	receiver_unauthorized: "stop",
	receiver_capability_missing: "stop",
	codex_rejected: "stop",
	codex_protocol_error: "stop",
	codex_thread_unavailable: "stop",
	journal_unavailable: "stop",
	owner_stale: "stop",
	binding_changed: "stop",
	content_too_large: "stop",
	internal_error: "stop",
} as const satisfies Record<string, Disposition>;
// Unknown structured server codes remain strings and retain their origin's classification.
export class DeliveryFailure extends CliError {
	constructor(
		message: string,
		code: string,
		readonly disposition: Disposition,
		readonly retryAfterMs?: number,
		readonly chatId?: string,
	) {
		super(message, code);
	}
}
