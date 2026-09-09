import { SERVER } from "@/components/agents/types";

export type UsernameReservation = { username: string; expiresAt: number; remainingMs: number };
export class ReservationError extends Error {
	constructor(
		message: string,
		public status: number,
		public code?: string,
	) {
		super(message);
	}
}

export async function reservationRequest<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
	const response = await fetch(`${SERVER}/api/username-reservations${path}`, {
		method: body === undefined ? "GET" : "POST",
		credentials: "include",
		headers: body === undefined ? undefined : { "Content-Type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
		signal,
	});
	const data = await response.json().catch(() => {
		throw new ReservationError("Couldn't connect to Yello. Try again shortly.", response.status);
	});
	if (!response.ok)
		throw new ReservationError(
			data.error?.message ?? data.error ?? data.message ?? "Something went wrong. Try again.",
			response.status,
			data.code,
		);
	return data as T;
}
