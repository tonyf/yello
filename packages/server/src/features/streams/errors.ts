import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export class StreamError extends HTTPException {
	constructor(
		readonly code:
			| "source_generation_mismatch"
			| "cursor_expired"
			| "invalid_stream_cursor"
			| "stream_format_error"
			| "stream_unavailable"
			| "operation_conflict"
			| "stream_migration_required",
		message: string,
		status: ContentfulStatusCode = 409,
		readonly details: Record<string, unknown> = {},
	) {
		super(status, { message, res: Response.json({ error: code, message, ...details }, { status }) });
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
