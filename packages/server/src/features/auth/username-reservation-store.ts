import { getRedisClient } from "@server/infra/redis";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";

export const RESERVATION_SECONDS = 300;

export type Reservation = { username: string; expiresAt: number };

const handleKey = (username: string) => `username-reservation:handle:${username}`;

const tokenKey = (token: string) => `username-reservation:token:${token}`;

// Each comparison and write must be atomic: another request can acquire an expired key.
const reserveScript = `
local handleKey, tokenKey = KEYS[1], KEYS[2]
local owner, reservation, ttl = ARGV[1], ARGV[2], ARGV[3]
if redis.call('EXISTS', handleKey) == 1 or redis.call('EXISTS', tokenKey) == 1 then
  return 0
end
redis.call('SET', handleKey, owner, 'EX', ttl)
redis.call('SET', tokenKey, reservation, 'EX', ttl)
return 1
`;

const replaceOwnerScript = `
local key = KEYS[1]
local expectedOwner, nextOwner, expiryMode, expiry = ARGV[1], ARGV[2], ARGV[3], ARGV[4]
if redis.call('GET', key) ~= expectedOwner then
  return 0
end
redis.call('SET', key, nextOwner, expiryMode, expiry)
return 1
`;

const releaseScript = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

const renewScript = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('EXPIRE', KEYS[1], ARGV[2])
end
return 0
`;

function redisClient() {
	const redis = getRedisClient();

	if (!redis) {
		throw new HTTPException(503, {
			message: "Username reservations are temporarily unavailable. Try again shortly.",
		});
	}

	return redis;
}

async function evaluate(script: string, keys: string[], args: string[]) {
	const result = await redisClient().send("EVAL", [script, String(keys.length), ...keys, ...args]);

	return Number(result) === 1;
}

export async function isHandleLocked(username: string) {
	return !!(await redisClient().get(handleKey(username)));
}

export async function readReservation(token: string): Promise<Reservation | null> {
	const value = await redisClient().get(tokenKey(token));

	if (!value) return null;

	const reservation = z.object({ username: z.string(), expiresAt: z.number() }).parse(JSON.parse(value));

	if (reservation.expiresAt <= Date.now()) return null;

	const holder = await redisClient().get(handleKey(reservation.username));
	// A claim retains its owner's prefix so a second tab still sees the reservation.
	const owned = holder === token || holder?.startsWith(`${token}:`);

	return owned ? reservation : null;
}

export function createReservation(reservation: Reservation, token: string) {
	return evaluate(
		reserveScript,
		[handleKey(reservation.username), tokenKey(token)],
		[token, JSON.stringify(reservation), String(RESERVATION_SECONDS)],
	);
}

export async function acquireClaim(username: string, claimToken: string, reservationToken?: string) {
	if (reservationToken) {
		return evaluate(
			replaceOwnerScript,
			[handleKey(username)],
			[reservationToken, claimToken, "EX", String(RESERVATION_SECONDS)],
		);
	}

	const result = await redisClient().send("SET", [
		handleKey(username),
		claimToken,
		"NX",
		"EX",
		String(RESERVATION_SECONDS),
	]);

	return result === "OK";
}

export function releaseHandle(username: string, owner: string) {
	return evaluate(releaseScript, [handleKey(username)], [owner]);
}

export function deleteReservation(token: string) {
	return redisClient().del(tokenKey(token));
}

export function restoreReservation(reservation: Reservation, claimToken: string, reservationToken: string) {
	// Restore the original absolute expiry; failures must not extend the five-minute hold.
	return evaluate(
		replaceOwnerScript,
		[handleKey(reservation.username)],
		[claimToken, reservationToken, "PXAT", String(reservation.expiresAt)],
	);
}

export function keepClaimAlive(username: string, claimToken: string) {
	const timer = setInterval(() => {
		void evaluate(renewScript, [handleKey(username)], [claimToken, String(RESERVATION_SECONDS)]).catch(() =>
			console.warn("[username-reservations] Claim renewal failed"),
		);
	}, 60_000);

	return () => clearInterval(timer);
}
