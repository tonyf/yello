export class StreamError extends Error {
	constructor(
		readonly code:
			| "cursor_expired"
			| "invalid_stream_cursor"
			| "stream_format_error"
			| "stream_unavailable"
			| "operation_conflict"
			| "stream_migration_required",
		message: string,
		readonly status = 409,
		readonly details: Record<string, unknown> = {},
	) {
		super(message);
	}
}
export class AppendPositionMismatch extends Error {}
export function expiredCursor(earliest?: string): never {
	throw new StreamError(
		"cursor_expired",
		"Conversation history no longer covers this checkpoint. Choose an explicit recovery position.",
		410,
		earliest ? { earliestNextSeqNum: earliest } : {},
	);
}
