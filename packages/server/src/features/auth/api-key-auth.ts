import { db } from "@server/db";
import { API_KEY_HEADER, API_KEY_PATTERN } from "@server/protocol/api-keys";
import { ApiKeyMetadata } from "@server/schemas/api-keys";
import { createMiddleware } from "hono/factory";
import { apiKeyRouteScopes } from "./api-key-scopes";
import { auth } from "./auth";
import type { AuthType } from "./middleware";

/** Resolves a user API key to its owner, never to a Better Auth session. */
export const authenticateApiKey = createMiddleware<{ Variables: AuthType }>(async (c, next) => {
	if (c.req.header("authorization"))
		return c.json({ error: "ambiguous_credentials", message: "Send an API key or a bearer token, not both" }, 400);

	const secret = c.req.header(API_KEY_HEADER) ?? "";

	// Malformed values never reach the database or Better Auth's error log.
	if (!API_KEY_PATTERN.test(secret)) return c.json({ error: "Unauthorized" }, 401);

	const { valid, key } = await auth.api.verifyApiKey({ body: { key: secret } });

	if (!valid || !key) return c.json({ error: "Unauthorized" }, 401);

	const required = apiKeyRouteScopes(c);

	if (!required) return c.json({ error: "api_key_forbidden", message: "This endpoint does not accept API keys" }, 403);

	const granted = new Set(key.permissions?.scopes);

	const missing = required.find((scope) => !granted.has(scope));

	if (missing) return c.json({ error: `Requires scope ${missing}` }, 403);

	const { organizationId } = ApiKeyMetadata.parse(key.metadata);

	const user = await db.query.user.findFirst({ where: { id: { eq: key.referenceId } } });

	const banned = user?.banned && (!user.banExpires || user.banExpires > new Date());

	if (!user || banned) return c.json({ error: "Unauthorized" }, 401);

	// An org-pinned key dies with its owner's membership.
	const member = organizationId
		? await db.query.member.findFirst({ where: { organizationId: { eq: organizationId }, userId: { eq: user.id } } })
		: null;

	if (organizationId && !member) return c.json({ error: "Unauthorized" }, 401);

	c.set("user", user);
	c.set("agent", null);
	c.set("agentSession", null);
	c.set("activeOrganizationId", organizationId);

	await next();
});
