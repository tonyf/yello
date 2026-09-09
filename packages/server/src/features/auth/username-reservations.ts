import { db } from "@server/db";
import { handleRegistry, organization, user } from "@server/db/schema";
import { getRedisClient } from "@server/infra/redis";
import { normalizeUsername, Username } from "@server/protocol/username";
import { eq } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";

export const RESERVATION_SECONDS = 300;
export const RESERVATION_COOKIE = "yello_username_reservation";
const handleKey = (username: string) => `username-reservation:handle:${username}`;
const tokenKey = (token: string) => `username-reservation:token:${token}`;
export type Reservation = { username: string; expiresAt: number };

function redisClient() {
	const redis = getRedisClient();
	if (!redis)
		throw new HTTPException(503, {
			message: "Username reservations are temporarily unavailable. Try again shortly.",
		});
	return redis;
}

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
	return !(await redisClient().get(handleKey(username))) && !(await handleExists(username));
}

async function release(username: string, token: string) {
	await redisClient().send("EVAL", [
		"if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0",
		"1",
		handleKey(username),
		token,
	]);
}

export async function currentReservation(token: string | undefined): Promise<Reservation | null> {
	if (!token) return null;
	const redis = redisClient();
	const value = await redis.get(tokenKey(token));
	if (!value) return null;
	const reservation = JSON.parse(value) as Reservation;
	const holder = await redis.get(handleKey(reservation.username));
	// An in-flight claim keeps its owner's token as a prefix so other tabs still see the reservation.
	if (reservation.expiresAt <= Date.now() || (holder !== token && !holder?.startsWith(`${token}:`))) return null;
	return reservation;
}

export async function reserveUsername(username: string, token: string) {
	username = Username.parse(normalizeUsername(username));
	const redis = redisClient();
	const reservation = { username, expiresAt: Date.now() + RESERVATION_SECONDS * 1000 };
	// The handle lock is also used by ordinary claims, so check-and-reserve cannot race a signup.
	const acquired = await redis.send("EVAL", [
		"if redis.call('EXISTS', KEYS[1]) == 1 or redis.call('EXISTS', KEYS[2]) == 1 then return 0 end redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[3]) redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3]) return 1",
		"2",
		handleKey(username),
		tokenKey(token),
		token,
		JSON.stringify(reservation),
		String(RESERVATION_SECONDS),
	]);
	if (Number(acquired) !== 1)
		throw new HTTPException(409, { message: "That username is no longer available. Try another." });
	try {
		if (await handleExists(username))
			throw new HTTPException(409, { message: "That username is already taken. Try another." });
		return reservation;
	} catch (error) {
		await release(username, token);
		await redis.del(tokenKey(token));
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
	const redis = redisClient();
	const claimToken = token ? `${token}:${crypto.randomUUID()}` : crypto.randomUUID();
	const reservation = token ? await currentReservation(token) : null;
	if (token && (!reservation || reservation.username !== username)) {
		throw new HTTPException(410, { message: "Your reservation expired. Reserve your username again to continue." });
	}
	const acquired = token
		? await redis.send("EVAL", [
				"if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3]) return 1",
				"1",
				handleKey(username),
				token,
				claimToken,
				String(RESERVATION_SECONDS),
			])
		: await redis.send("SET", [handleKey(username), claimToken, "NX", "EX", String(RESERVATION_SECONDS)]);
	if (!acquired || acquired === "0")
		throw new HTTPException(409, { message: "That username is currently reserved. Try another." });
	// Keep an in-flight write protected even if an external email provider is slow.
	const renewal = setInterval(() => {
		void redis
			.send("EVAL", [
				"if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('EXPIRE', KEYS[1], ARGV[2]) end return 0",
				"1",
				handleKey(username),
				claimToken,
				String(RESERVATION_SECONDS),
			])
			.catch(() => {});
	}, 60_000);
	let succeeded = false;
	try {
		const response = await operation();
		succeeded = token ? await persistedUsernameClaim(response, username, expectedUserId) : response.ok;
		return response;
	} finally {
		clearInterval(renewal);
		try {
			const remaining = reservation ? reservation.expiresAt - Date.now() : 0;
			if (!succeeded && token && remaining > 0) {
				await redis.send("EVAL", [
					"if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('SET', KEYS[1], ARGV[2], 'PXAT', ARGV[3]) end return 1",
					"1",
					handleKey(username),
					claimToken,
					token,
					String(reservation?.expiresAt),
				]);
			} else {
				await release(username, claimToken);
				if (token) await redis.del(tokenKey(token));
			}
		} catch {
			// The lock expires on its own. Cleanup must never replace the auth result.
			console.warn("[username-reservations] Lock cleanup failed; awaiting TTL expiry");
		}
	}
}

async function includeReservationsInAvailability(response: Response, username: string, field = "available") {
	// Keep Better Auth's validation and persisted-user check before checking reservations.
	if (!response.ok) return response;
	const result = await response.clone().json();
	if (result[field] !== true || (await usernameAvailable(username))) return response;
	const headers = new Headers(response.headers);
	headers.delete("content-length");
	return Response.json({ ...result, [field]: false }, { status: response.status, headers });
}

/** Cover public signup, profile edits, admin edits, and organization slug claims. */
export async function guardUsernameClaim(
	request: Request,
	handler: (request: Request) => Promise<Response>,
	owner?: { token: string; userId: string },
) {
	if (request.method !== "POST") return handler(request);
	const path = decodeURIComponent(new URL(request.url).pathname).replace(/\/+$/, "");
	// Match Better Auth's parser: JSON takes precedence; form fields use the last
	// value for duplicate keys. Inspect a clone so auth receives the original body.
	const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
	const isForm =
		!/^application\/([a-z0-9.+-]*\+)?json/i.test(contentType) &&
		(contentType.includes("application/x-www-form-urlencoded") || contentType.includes("multipart/form-data"));
	const body = await (isForm
		? request
				.clone()
				.formData()
				.then((form) => Object.fromEntries(form))
		: request.clone().json()
	).catch(() => null);
	if (path === "/api/auth/is-username-available" && typeof body?.username === "string") {
		return includeReservationsInAvailability(await handler(request), body.username);
	}
	if (path === "/api/auth/organization/check-slug" && typeof body?.slug === "string") {
		return includeReservationsInAvailability(await handler(request), body.slug, "status");
	}
	let handle: unknown;
	if (path === "/api/auth/sign-up/email") {
		// Better Auth promotes displayUsername to username when username is omitted.
		handle = body?.username ?? body?.displayUsername;
	} else if (path === "/api/auth/update-user") handle = body?.username;
	else if (["/api/auth/admin/create-user", "/api/auth/admin/update-user"].includes(path))
		handle = body?.data?.username;
	else if (path === "/api/auth/organization/create") handle = body?.slug;
	else if (path === "/api/auth/organization/update") handle = body?.data?.slug;
	if (typeof handle !== "string" || !handle) return handler(request);
	const normalized = normalizeUsername(handle);
	if (path === "/api/auth/update-user" && owner) {
		const held = await currentReservation(owner.token);
		if (held?.username === normalized)
			return withUsernameClaim(normalized, () => handler(request), owner.token, owner.userId);
	}
	return withUsernameClaim(normalized, () => handler(request));
}
