import { logger, serializeError } from "@server/infra/logger";
import type { ErrorHandler, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { timeout } from "hono/timeout";
import type { AppEnv } from "./types";

export const API_BODY_LIMIT_BYTES = 256 * 1024;
export const AVATAR_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

function isAvatarUpload(method: string, path: string) {
	return method === "PUT" && (path === "/api/users/me/avatar" || /^\/api\/agents\/[^/]+\/avatar$/.test(path));
}

function contentSecurityPolicy() {
	return {
		defaultSrc: ["'self'"],
		scriptSrc: ["'self'"],
		// Radix/shadcn components set inline style attributes.
		styleSrc: ["'self'", "'unsafe-inline'"],
		imgSrc: ["'self'", "blob:", "data:", "https:"],
		fontSrc: ["'self'", "data:"],
		connectSrc: ["'self'"],
		frameAncestors: ["'self'"],
	};
}

export const securityHeaders = secureHeaders({
	contentSecurityPolicy: contentSecurityPolicy(),
});

export const apiRequestLog = createMiddleware<AppEnv>(async (c, next) => {
	const requestId = c.get("requestId");
	const startedAt = performance.now();
	await next();
	logger.info("request", {
		requestId,
		method: c.req.method,
		path: c.req.path,
		status: c.res.status,
		durationMs: Math.round(performance.now() - startedAt),
	});
});

export function createApiTimeout(durationMs: number): MiddlewareHandler<AppEnv> {
	const middleware = timeout(
		durationMs,
		(c) => new HTTPException(504, { res: c.json({ error: "Request timed out" }, 504) }),
	);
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
		path: c.req.path,
		requestId: c.get("requestId"),
		...serializeError(error),
	});
	return c.json({ error: "Internal server error" }, 500);
};
