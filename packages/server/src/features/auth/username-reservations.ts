import { db } from "@server/db";
import { handleRegistry, organization, user } from "@server/db/schema";
import { normalizeUsername, Username } from "@server/protocol/username";
import { eq } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Reservation } from "./username-reservation-store";
import * as store from "./username-reservation-store";

export { RESERVATION_SECONDS, type Reservation } from "./username-reservation-store";

export const RESERVATION_COOKIE = "yello_username_reservation";

type OwnedReservation = Reservation & { token: string };

type UsernameClaim = {
	username: string;
	lockToken: string;
	reservation: OwnedReservation | null;
};

export async function handleExists(username: string): Promise<boolean> {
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

export async function usernameAvailable(username: string): Promise<boolean> {
	const handle = normalizeUsername(username);

	if (await store.isHandleLocked(handle)) return false;

	return !(await handleExists(handle));
}

export async function currentReservation(token: string | undefined): Promise<Reservation | null> {
	return token ? store.readReservation(token) : null;
}

export async function reserveUsername(username: string, token: string): Promise<Reservation> {
	const reservation = {
		username: Username.parse(normalizeUsername(username)),
		expiresAt: Date.now() + store.RESERVATION_SECONDS * 1000,
	};

	// Lock first so a competing auth write cannot race the database check.
	const acquired = await store.createReservation(reservation, token);

	if (!acquired) {
		throw new HTTPException(409, { message: "That username is no longer available. Try another." });
	}

	try {
		if (await handleExists(reservation.username)) {
			throw new HTTPException(409, { message: "That username is already taken. Try another." });
		}

		return reservation;
	} catch (error) {
		await store.releaseHandle(reservation.username, token);
		await store.deleteReservation(token);
		throw error;
	}
}

// Keep the handle locked through auth, including slow email callbacks and thrown errors.
export async function withUsernameClaim(
	username: string,
	operation: () => Promise<Response>,
	reservationToken?: string,
	expectedUserId?: string,
): Promise<Response> {
	const claim = await beginClaim(username, reservationToken);
	const stopRenewal = store.keepClaimAlive(claim.username, claim.lockToken);
	let reservationConsumed = false;

	try {
		const response = await operation();

		if (claim.reservation) {
			reservationConsumed = await hasPersistedClaim(response, username, expectedUserId);
		}

		return response;
	} finally {
		stopRenewal();
		await finishClaim(claim, reservationConsumed);
	}
}

async function beginClaim(username: string, token?: string): Promise<UsernameClaim> {
	let reservation: OwnedReservation | null = null;

	if (token) {
		const held = await currentReservation(token);

		if (!held || held.username !== username) {
			throw new HTTPException(410, {
				message: "Your reservation expired. Reserve your username again to continue.",
			});
		}

		reservation = { ...held, token };
	}

	const lockToken = token ? `${token}:${crypto.randomUUID()}` : crypto.randomUUID();
	const acquired = await store.acquireClaim(username, lockToken, token);

	if (!acquired) {
		throw new HTTPException(409, { message: "That username is currently reserved. Try another." });
	}

	return { username, lockToken, reservation };
}

async function finishClaim({ username, lockToken, reservation }: UsernameClaim, reservationConsumed: boolean) {
	try {
		// A failed claim keeps the owner's hold, but never extends its original deadline.
		if (reservation && !reservationConsumed && reservation.expiresAt > Date.now()) {
			await store.restoreReservation(reservation, lockToken, reservation.token);

			return;
		}

		await store.releaseHandle(username, lockToken);

		if (reservation) await store.deleteReservation(reservation.token);
	} catch {
		// Auth may already have committed. Preserve its response and let the lock expire.
		console.warn("[username-reservations] Lock cleanup failed; awaiting TTL expiry");
	}
}

async function hasPersistedClaim(response: Response, username: string, expectedUserId?: string): Promise<boolean> {
	if (!response.ok) return false;

	// Duplicate-email signup can return synthetic user data; verify ownership in the database.
	const result = await response
		.clone()
		.json()
		.catch(() => null);

	const userId = z.string().safeParse(expectedUserId ?? result?.user?.id).data;

	if (userId === undefined) return false;

	try {
		const owner = await db.query.user.findFirst({
			where: { id: { eq: userId }, username: { eq: username } },
			columns: { id: true },
		});

		return !!owner;
	} catch {
		// A verification outage must not discard a committed auth response or consume the hold.
		console.warn("[username-reservations] Claim verification failed; preserving reservation");

		return false;
	}
}
