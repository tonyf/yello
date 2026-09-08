export class DeliveryError extends Error {
	constructor(
		public readonly code: string,
		message: string,
		public readonly status: 401 | 403 | 409 | 410 | 422 | 503,
		public readonly chatId?: string,
	) {
		super(message);
	}
}

/** Current S2 SDK positions are numbers; reject unsupported ranges, never round. */
export function sdkPosition(value: string | number, chatId?: string): number {
	const position = Number(value);
	if (!Number.isSafeInteger(position) || position < 0)
		throw new DeliveryError("position_unsupported", "Stream position exceeds the supported SDK range", 422, chatId);
	return position;
}
