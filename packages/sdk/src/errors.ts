import { z } from "zod";

const ErrorBody = z.object({
	message: z.string().optional().catch(undefined),
	error: z.string().optional().catch(undefined),
	code: z.string().optional().catch(undefined),
});

/** A non-2xx Yello API response. `code` is the server's machine-readable error, when it sent one. */
export class YelloError extends Error {
	override readonly name = "YelloError";

	constructor(
		message: string,
		readonly status: number,
		readonly code: string,
		readonly body: string,
		readonly requestId?: string,
		readonly retryAfter?: number,
	) {
		super(message);
	}

	static async from(response: Response): Promise<YelloError> {
		const text = await response.text();

		let body: unknown = {};

		// Proxies and gateways can answer with HTML or an empty body.
		try {
			body = JSON.parse(text);
		} catch {}

		const { message, error, code } = ErrorBody.catch({}).parse(body);

		const retryAfter = response.headers.get("retry-after");

		return new YelloError(
			message || error || `HTTP ${response.status}`,
			response.status,
			code ?? (error && /^[a-z][a-z0-9_]*$/.test(error) ? error : `http_${response.status}`),
			text,
			response.headers.get("x-request-id") ?? undefined,
			retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined,
		);
	}
}
