import { auth } from "@server/features/auth/auth";
import {
	currentReservation,
	RESERVATION_COOKIE,
	RESERVATION_SECONDS,
	reserveUsername,
	usernameAvailable,
	withUsernameClaim,
} from "@server/features/auth/username-reservations";
import { getWebUrl } from "@server/infra/portless";
import { rateLimit } from "@server/infra/rate-limit";
import { ReservationUsername, ReservedSignupBody } from "@server/schemas/username-reservations";
import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";

const app = new Hono()
	// Return consistent JSON errors when reservation storage is unavailable.
	.onError((error, c) => {
		if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);

		return c.json({ error: "Username reservations are temporarily unavailable. Try again shortly." }, 503);
	})

	// Prevent cached availability results and reject requests from other origins.
	.use("*", async (c, next) => {
		c.header("Cache-Control", "no-store");

		const origin = c.req.header("origin");

		if (origin && origin !== new URL(getWebUrl()).origin && origin !== new URL(c.req.url).origin) {
			return c.json({ error: "This request must come from Yello." }, 403);
		}

		await next();
	})

	.use("*", rateLimit({ name: "username-availability", limit: 60, windowSeconds: 60 }))

	// Include the caller's active reservation in availability results.
	.get("/availability", async (c) => {
		// Validate and normalize the handle before checking availability.
		const parsed = ReservationUsername.safeParse(c.req.query("username"));

		if (!parsed.success) {
			return c.json({ error: "Use 3–32 letters, numbers, or hyphens. Start and end with a letter or number." }, 400);
		}

		// A caller can continue with the username they already reserved.
		const ownReservation = await currentReservation(getCookie(c, RESERVATION_COOKIE));
		const reserved = ownReservation?.username === parsed.data;

		return c.json({ username: parsed.data, available: reserved || (await usernameAvailable(parsed.data)), reserved });
	})

	// Return the original deadline so refreshing cannot extend a reservation.
	.get("/current", async (c) => {
		const reservation = await currentReservation(getCookie(c, RESERVATION_COOKIE));

		if (!reservation) {
			return c.json({ error: "Your reservation expired. Reserve your username again to continue." }, 410);
		}

		return c.json({ ...reservation, remainingMs: Math.max(0, reservation.expiresAt - Date.now()) });
	})

	// Keep one reservation per browser until signup or expiry.
	.post("/", rateLimit({ name: "username-reserve", limit: 5, windowSeconds: 300 }), async (c) => {
		// Validate the requested handle before creating an ownership token.
		const body = await c.req.json().catch(() => null);
		const parsed = ReservationUsername.safeParse(body?.username);

		if (!parsed.success) {
			return c.json({ error: "Enter a valid username using 3–32 letters, numbers, or hyphens." }, 400);
		}

		// Reuse the current hold; another tab must not replace its ownership cookie.
		const existingToken = getCookie(c, RESERVATION_COOKIE);
		const existing = await currentReservation(existingToken);

		if (existing) {
			if (existing.username !== parsed.data) {
				return c.json(
					{
						code: "ACTIVE_RESERVATION",
						error: `You already reserved @${existing.username}. Continue signup, or wait for the reservation to expire before choosing another username.`,
					},
					409,
				);
			}

			return c.json({ ...existing, remainingMs: Math.max(0, existing.expiresAt - Date.now()) });
		}

		// Acquire the hold before sending its private ownership cookie.
		const token = crypto.randomUUID() + crypto.randomUUID();
		const reservation = await reserveUsername(parsed.data, token);

		setCookie(c, RESERVATION_COOKIE, token, {
			httpOnly: true,
			secure: process.env.NODE_ENV === "production" || new URL(c.req.url).protocol === "https:",
			sameSite: "Lax",
			path: "/api",
			maxAge: RESERVATION_SECONDS,
		});

		return c.json({ ...reservation, remainingMs: Math.max(0, reservation.expiresAt - Date.now()) }, 201);
	})

	// Take the username from the reservation, never from the signup body.
	.post("/signup", rateLimit({ name: "reserved-signup", limit: 10, windowSeconds: 300 }), async (c) => {
		// Validate account details independently of the reserved username.
		const parsed = ReservedSignupBody.safeParse(await c.req.json().catch(() => null));

		if (!parsed.success) {
			return c.json({ error: "Enter your name, a valid email, and a password with 8–128 characters." }, 400);
		}

		// Require a live reservation owned by this browser.
		const token = getCookie(c, RESERVATION_COOKIE);
		const reservation = await currentReservation(token);

		if (!reservation || !token) {
			return c.json({ error: "Your reservation expired. Reserve your username again to continue." }, 410);
		}

		// Forward account creation to Better Auth with the reserved handle.
		const headers = new Headers(c.req.raw.headers);
		headers.set("Content-Type", "application/json");
		headers.delete("content-length");

		const signupRequest = new Request(new URL("/api/auth/sign-up/email", c.req.url), {
			method: "POST",
			headers,
			body: JSON.stringify({
				...parsed.data,
				username: reservation.username,
				callbackURL: "/onboarding?step=cli",
			}),
		});

		// Keep the handle locked until Better Auth finishes creating the account.
		return withUsernameClaim(reservation.username, () => auth.handler(signupRequest), token);
	});

export default app;
