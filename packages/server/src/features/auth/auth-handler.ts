import { normalizeUsername } from "@server/protocol/username";
import { HTTPException } from "hono/http-exception";
import { parse as parseCookies } from "hono/utils/cookie";
import { auth } from "./auth";
import { currentReservation, RESERVATION_COOKIE, usernameAvailable, withUsernameClaim } from "./username-reservations";

type ReservationOwner = { token: string; userId: string };
type RequestBody = Record<string, unknown>;
type ClaimRoute = { handle: (body: RequestBody) => unknown; availabilityField?: string };

function nestedField(value: unknown, field: string) {
	return value && typeof value === "object" ? (value as RequestBody)[field] : undefined;
}

// These fields mirror the values Better Auth persists, including its display-name fallback.
const claimRoutes: Record<string, ClaimRoute> = {
	"/api/auth/sign-up/email": { handle: (body) => body.username ?? body.displayUsername },
	"/api/auth/update-user": { handle: (body) => body.username },
	"/api/auth/admin/create-user": { handle: (body) => nestedField(body.data, "username") },
	"/api/auth/admin/update-user": { handle: (body) => nestedField(body.data, "username") },
	"/api/auth/organization/create": { handle: (body) => body.slug },
	"/api/auth/organization/update": { handle: (body) => nestedField(body.data, "slug") },
	"/api/auth/is-username-available": { handle: (body) => body.username, availabilityField: "available" },
	"/api/auth/organization/check-slug": { handle: (body) => body.slug, availabilityField: "status" },
};

function authPath(request: Request) {
	return decodeURIComponent(new URL(request.url).pathname).replace(/\/+$/, "");
}

async function readClaimBody(request: Request): Promise<RequestBody | null> {
	// Match Better Auth: JSON takes precedence and duplicate form fields use the last value.
	const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
	const isJson = /^application\/([a-z0-9.+-]*\+)?json/i.test(contentType);
	const isForm =
		contentType.includes("application/x-www-form-urlencoded") || contentType.includes("multipart/form-data");

	try {
		const copy = request.clone();
		const body: unknown = !isJson && isForm ? Object.fromEntries(await copy.formData()) : await copy.json();
		return body && typeof body === "object" ? (body as RequestBody) : null;
	} catch {
		// Leave malformed-body errors to Better Auth without consuming the original request.
		return null;
	}
}

async function includeReservationsInAvailability(response: Response, username: string, field: string) {
	// Better Auth must validate and authorize the request before reservations affect its result.
	if (!response.ok) return response;
	const result = await response.clone().json();
	if (result[field] !== true || (await usernameAvailable(username))) return response;

	const headers = new Headers(response.headers);
	headers.delete("content-length");
	return Response.json({ ...result, [field]: false }, { status: response.status, headers });
}

export async function guardUsernameClaim(
	request: Request,
	handler: (request: Request) => Promise<Response>,
	owner?: ReservationOwner,
) {
	if (request.method !== "POST") return handler(request);
	const path = authPath(request);
	const route = claimRoutes[path];
	if (!route) return handler(request);

	const body = await readClaimBody(request);
	const handle = body ? route.handle(body) : undefined;
	if (typeof handle !== "string" || !handle) return handler(request);

	const username = normalizeUsername(handle);
	if (route.availabilityField) {
		return includeReservationsInAvailability(await handler(request), username, route.availabilityField);
	}

	if (path === "/api/auth/update-user" && owner) {
		const reservation = await currentReservation(owner.token);
		if (reservation?.username === username) {
			return withUsernameClaim(username, () => handler(request), owner.token, owner.userId);
		}
	}

	return withUsernameClaim(username, () => handler(request));
}

async function reservationOwner(request: Request): Promise<ReservationOwner | undefined> {
	if (request.method !== "POST" || authPath(request) !== "/api/auth/update-user") return;
	const token = parseCookies(request.headers.get("cookie") ?? "", RESERVATION_COOKIE)[RESERVATION_COOKIE];
	if (!token) return;

	const session = await auth.api.getSession({ headers: request.headers });
	return session ? { token, userId: session.user.id } : undefined;
}

export async function handleAuthRequest(request: Request) {
	// Better Auth skips after hooks on unexpected throws and raw Responses; the claim needs finally cleanup.
	try {
		const owner = await reservationOwner(request);
		return await guardUsernameClaim(request, (request) => auth.handler(request), owner);
	} catch (error) {
		if (error instanceof HTTPException) return Response.json({ message: error.message }, { status: error.status });
		throw error;
	}
}
