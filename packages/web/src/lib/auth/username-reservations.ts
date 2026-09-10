import { z } from "zod";
import { SERVER } from "@/components/agents/types";

export const UsernameReservation = z.object({ username: z.string(), expiresAt: z.number(), remainingMs: z.number() });

export type UsernameReservation = z.infer<typeof UsernameReservation>;

export const UsernameAvailability = z.object({
	username: z.string(),
	available: z.boolean(),
	reserved: z.boolean().optional(),
});

type ReservationInput = { username: string } | { name: string; email: string; password: string };

const ReservationFailure = z.object({
	error: z.union([z.string(), z.object({ message: z.string() })]).optional(),
	message: z.string().optional(),
	code: z.string().optional(),
});

export class ReservationError extends Error {
	constructor(
		message: string,
		public status: number,
		public code?: string,
	) {
		super(message);
	}
}

export async function reservationRequest(path: string, body?: ReservationInput, signal?: AbortSignal) {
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

	if (!response.ok) {
		const failure = ReservationFailure.safeParse(data).data;
		const nestedMessage = z.object({ message: z.string() }).safeParse(failure?.error).data?.message;
		const errorText = z.string().safeParse(failure?.error).data;
		throw new ReservationError(
			nestedMessage ?? errorText ?? failure?.message ?? "Something went wrong. Try again.",
			response.status,
			failure?.code,
		);
	}

	return z.json().parse(data);
}
