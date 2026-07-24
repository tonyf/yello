import type { AuthenticatedAuthType, AuthType } from "@server/features/auth/auth";
import { requireAuth } from "@server/features/auth/auth";
import { requireHumanSession } from "@server/features/auth/human-session";
import { Hono } from "hono";
import { createFactory } from "hono/factory";

export const factory = createFactory<{ Variables: AuthType }>();

export function apiApp(options?: { strict?: boolean }) {
	return new Hono<{ Variables: AuthType }>(options);
}

export function authedApp(options?: { requireAuth?: boolean }) {
	const app = new Hono<{ Variables: AuthenticatedAuthType }>();
	return options?.requireAuth === false ? app : app.use("*", requireAuth);
}

export function humanAuthedApp() {
	return new Hono<{ Variables: AuthenticatedAuthType }>().use("*", requireHumanSession);
}
