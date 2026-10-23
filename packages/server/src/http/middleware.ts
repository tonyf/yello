import { logger, serializeError } from "@server/infra/logger";
import { scrubTokens } from "@server/infra/sentry-scrub";
import { API_BODY_LIMIT_BYTES } from "@server/protocol/limits";
import type { ErrorHandler, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { timeout } from "hono/timeout";
import { markServerOperationTimedOut } from "./server-usage";
import type { AppEnv } from "./types";

export { API_BODY_LIMIT_BYTES } from "@server/protocol/limits";

export const AVATAR_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

function isAvatarUpload(method: string, path: string) {
	return (
		(method === "POST" && path === "/api/auth/avatar/upload") ||
		(method === "PUT" && /^\/api\/agents\/[^/]+\/avatar$/.test(path))
	);
}

function contentSecurityPolicy({ docsHydration = false }: { docsHydration?: boolean } = {}) {
	return {
		defaultSrc: ["'self'"],
		scriptSrc: ["'self'", ...(docsHydration ? ["'unsafe-inline'"] : [])],
		workerSrc: ["'self'", "blob:", "data:"],
		// Radix/shadcn components set inline style attributes.
		styleSrc: ["'self'", "'unsafe-inline'"],
		imgSrc: ["'self'", "blob:", "data:", "https:"],
		fontSrc: ["'self'", "data:"],
		connectSrc: ["'self'", "https://o4512043556339712.ingest.us.sentry.io"],
		frameAncestors: ["'self'"],
	};
}

const defaultSecurityHeaders = secureHeaders({
	contentSecurityPolicy: contentSecurityPolicy(),
});

const docsSecurityHeaders = secureHeaders({
	contentSecurityPolicy: contentSecurityPolicy({ docsHydration: true }),
});

function isDocsDocumentRequest(path: string) {
	if (path === "/docs" || path === "/docs/") return true;

	if (!path.startsWith("/docs/")) return false;

	return !path.slice(path.lastIndexOf("/") + 1).includes(".");
}

export const securityHeaders: MiddlewareHandler<AppEnv> = (c, next) =>
	(isDocsDocumentRequest(c.req.path) ? docsSecurityHeaders : defaultSecurityHeaders)(c, next);

export function createApiTimeout(durationMs: number): MiddlewareHandler<AppEnv> {
	const middleware = timeout(durationMs, (c) => {
		markServerOperationTimedOut(c);

		return new HTTPException(504, { res: c.json({ error: "Request timed out" }, 504) });
	});

	return (c, next) => {
		if (c.req.path.startsWith("/api/presence/events")) return next();

		return middleware(c, next);
	};
}

export const apiTimeout = createApiTimeout(30_000);

const standardBodyLimit = bodyLimit({
	maxSize: API_BODY_LIMIT_BYTES,
	onError: (c) => c.json({ error: "Request body too large" }, 413),
});

const avatarBodyLimit = bodyLimit({
	maxSize: AVATAR_BODY_LIMIT_BYTES,
	onError: (c) => c.json({ error: "Request body too large" }, 413),
});

export const apiBodyLimit: MiddlewareHandler<AppEnv> = (c, next) =>
	(isAvatarUpload(c.req.method, c.req.path) ? avatarBodyLimit : standardBodyLimit)(c, next);

export const appErrorHandler: ErrorHandler<AppEnv> = (error, c) => {
	if (error instanceof HTTPException) return error.getResponse();

	logger.error("unhandled route error", {
		method: c.req.method,
		// Connect-link paths carry a live token.
		path: scrubTokens(c.req.path),
		requestId: c.get("requestId"),
		...serializeError(error),
	});

	return c.json({ error: "Internal server error" }, 500);
};
