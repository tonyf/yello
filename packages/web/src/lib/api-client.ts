import { createBrowserApiClient } from "@yellobook/core/browser";
import type { ApiType } from "@yellobook/server";
import { hc, parseResponse } from "hono/client";

const serverUrl = (import.meta.env.VITE_SERVER_URL ?? "").replace(/\/$/, "");

/** Error returned by the application API. */
export class ApiError extends Error {
	readonly status: number;
	readonly code?: string;
	readonly details: unknown;
	readonly requestId?: string;
	readonly retryAfterSeconds?: number;

	constructor(message: string, status: number, details?: unknown, requestId?: string, retryAfterSeconds?: number) {
		super(message);
		this.name = "ApiError";
		this.status = status;
		this.details = details;
		this.requestId = requestId;
		this.retryAfterSeconds = retryAfterSeconds;
		this.code =
			details && typeof details === "object" && typeof (details as { code?: unknown }).code === "string"
				? (details as { code: string }).code
				: undefined;
	}
}

async function apiErrorFromResponse(response: Response) {
	let message = `HTTP ${response.status}`;
	let details: unknown;
	try {
		const body = (await response.json()) as { error?: string; message?: string };
		message = body.message ?? body.error ?? message;
		details = body;
	} catch {
		// Keep the HTTP status fallback for non-JSON errors.
	}
	return new ApiError(
		message,
		response.status,
		details,
		response.headers.get("x-request-id") ?? undefined,
		parseRetryAfter(response.headers.get("retry-after")),
	);
}

async function apiFetch(input: RequestInfo | URL, init?: RequestInit) {
	const response = await globalThis.fetch(input, init);
	if (!response.ok) throw await apiErrorFromResponse(response);
	return response;
}

/** Typed Hono RPC client for the browser application API. */
export const api = hc<ApiType>(`${serverUrl}/api`, {
	fetch: apiFetch,
	init: { credentials: "include", redirect: "manual" },
});

/** Parse a successful RPC response while preserving its inferred response type. */
export const parseApiResponse = parseResponse;

/** @deprecated Compatibility bridge for contact and chat consumers pending typed RPC migration. */
export const browserApi = createBrowserApiClient({ baseUrl: serverUrl });

function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
	if (!value) return undefined;
	const trimmed = value.trim();
	if (/^\d+$/.test(trimmed)) {
		const seconds = Number(trimmed);
		return Number.isSafeInteger(seconds) ? seconds : undefined;
	}
	const retryAt = Date.parse(trimmed);
	return Number.isFinite(retryAt) ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : undefined;
}
