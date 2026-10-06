export class EventError extends Error {
	constructor(
		readonly code: string,
		readonly status: 403 | 404 | 409 | 503 = 409,
	) {
		super(code);
	}
}
