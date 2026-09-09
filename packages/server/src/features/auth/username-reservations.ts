import { db } from "@server/db";
import { handleRegistry, organization, user } from "@server/db/schema";
import { normalizeUsername, Username } from "@server/protocol/username";
import { eq } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";

import {
	acquireClaim,
	createReservation,
	deleteReservation,
	isHandleLocked,
	keepClaimAlive,
	RESERVATION_SECONDS,
	type Reservation,
	readReservation,
	releaseHandle,
	restoreReservation,
} from "./username-reservation-store";

export { RESERVATION_SECONDS, type Reservation } from "./username-reservation-store";
export const RESERVATION_COOKIE = "yello_username_reservation";

export async function handleExists(username: string) {
	const matches = await Promise.all([
		db.select({ id: user.id }).from(user).where(eq(user.username, username)).limit(1),
		db.select({ id: organization.id }).from(organization).where(eq(organization.slug, username)).limit(1),
		db
			.select({ id: handleRegistry.ownerId })
			.from(handleRegistry)
			.where(eq(handleRegistry.handle, username))
			.limit(1),
	]);
	return matches.some((rows) => rows.length > 0);
}

export async function usernameAvailable(username: string) {
	username = normalizeUsername(username);
	return !(await isHandleLocked(username)) && !(await handleExists(username));
}

export async function currentReservation(token: string | undefined): Promise<Reservation | null> {
	return token ? readReservation(token) : null;
}

export async function reserveUsername(username: string, token: string) {
	username = Username.parse(normalizeUsername(username));
	const reservation = { username, expiresAt: Date.now() + RESERVATION_SECONDS * 1000 };
	// Reservations and auth writes contend for the same handle lock.
	const acquired = await createReservation(reservation, token);
	if (!acquired) throw new HTTPException(409, { message: "That username is no longer available. Try another." });
	try {
		if (await handleExists(username))
			throw new HTTPException(409, { message: "That username is already taken. Try another." });
		return reservation;
	} catch (error) {
		await releaseHandle(username, token);
		await deleteReservation(token);
		throw error;
	}
}

/** Auth may return a synthetic success for an existing email; verify the actual row. */
async function persistedUsernameClaim(response: Response, username: string, expectedUserId?: string) {
	if (!response.ok) return false;
	const result = await response
		.clone()
		.json()
		.catch(() => null);
	const userId = expectedUserId ?? result?.user?.id;
	if (typeof userId !== "string") return false;
	try {
		const owner = await db.query.user.findFirst({
			where: { id: { eq: userId }, username: { eq: username } },
			columns: { id: true },
		});
		return !!owner;
	} catch {
		// Auth may have committed already. Keep its response and the original reservation.
		console.warn("[username-reservations] Claim verification failed; preserving reservation");
		return false;
	}
}

/** Hold the same Redis key through the database write, including failed auth requests. */
export async function withUsernameClaim(
	username: string,
	operation: () => Promise<Response>,
	token?: string,
	expectedUserId?: string,
) {
	const claimToken = token ? `${token}:${crypto.randomUUID()}` : crypto.randomUUID();
	const reservation = token ? await currentReservation(token) : null;
	if (token && (!reservation || reservation.username !== username)) {
		throw new HTTPException(410, { message: "Your reservation expired. Reserve your username again to continue." });
	}
	const acquired = await acquireClaim(username, claimToken, token);
	if (!acquired) {
		throw new HTTPException(409, { message: "That username is currently reserved. Try another." });
	}

	// Protect slow database writes and email callbacks until the auth handler finishes.
	const stopRenewal = keepClaimAlive(username, claimToken);
	let succeeded = false;
	try {
		const response = await operation();
		succeeded = token ? await persistedUsernameClaim(response, username, expectedUserId) : response.ok;
		return response;
	} finally {
		stopRenewal();
		await finishClaim(username, claimToken, succeeded, token, reservation);
	}
}

async function finishClaim(
	username: string,
	claimToken: string,
	succeeded: boolean,
	token: string | undefined,
	reservation: Reservation | null,
) {
	try {
		if (!succeeded && token && reservation && reservation.expiresAt > Date.now()) {
			await restoreReservation(reservation, claimToken, token);
			return;
		}

		await releaseHandle(username, claimToken);
		if (token) await deleteReservation(token);
	} catch {
		// Auth may already have committed. Cleanup must never replace its response or cookies.
		console.warn("[username-reservations] Lock cleanup failed; awaiting TTL expiry");
	}
}
