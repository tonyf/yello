import { db } from "@server/db";
import { auth, type AuthenticatedAuthType, requireAuth, requireHuman } from "@server/features/auth";
import { API_KEY_PREFIX } from "@server/protocol/api-keys";
import {
	ApiKeyListResponse,
	ApiKeyMetadata,
	ApiKeyParams,
	ApiKeyScope,
	CreateApiKeyBody,
	CreatedApiKey,
} from "@server/schemas/api-keys";
import { APIError } from "better-auth/api";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import { z } from "zod";

// API keys never reach these routes: setupAuth only admits keys on listed owner endpoints.
const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth, requireHuman)

	.post(
		"/",
		describeRoute({
			description: "Create a scoped user API key. The secret is returned once.",
			security: [{ bearerAuth: [] }],
			responses: {
				201: { description: "Created", content: { "application/json": { schema: resolver(CreatedApiKey) } } },
			},
		}),
		validator("json", CreateApiKeyBody),
		async (c) => {
			const user = c.get("user");
			const { name, scopes, organizationId, expiresInDays } = c.req.valid("json");

			const membership =
				organizationId &&
				(await db.query.member.findFirst({
					where: { organizationId: { eq: organizationId }, userId: { eq: user.id } },
				}));

			if (organizationId && !membership)
				return c.json(
					{ error: "organization_not_found", message: "You are not a member of that organization" },
					404,
				);

			const created = await auth.api.createApiKey({
				body: {
					name,
					userId: user.id,
					prefix: API_KEY_PREFIX,
					expiresIn: expiresInDays && expiresInDays * 86_400,
					permissions: { scopes },
					metadata: { organizationId },
				},
			});

			return c.json(
				{
					id: created.id,
					key: created.key,
					name: created.name,
					start: created.start,
					scopes,
					organizationId,
					lastUsedAt: null,
					expiresAt: created.expiresAt?.toISOString() ?? null,
					createdAt: created.createdAt.toISOString(),
				},
				201,
			);
		},
	)

	.get(
		"/",
		describeRoute({
			description: "List the signed-in user's API keys. Secrets are never returned.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: { description: "Success", content: { "application/json": { schema: resolver(ApiKeyListResponse) } } },
			},
		}),
		async (c) => {
			const { apiKeys } = await auth.api.listApiKeys({ headers: c.req.raw.headers });

			return c.json(
				{
					keys: apiKeys.map((key) => ({
						id: key.id,
						name: key.name,
						start: key.start,
						scopes: z.array(ApiKeyScope).parse(key.permissions?.scopes ?? []),
						organizationId: ApiKeyMetadata.parse(key.metadata).organizationId,
						lastUsedAt: key.lastRequest?.toISOString() ?? null,
						expiresAt: key.expiresAt?.toISOString() ?? null,
						createdAt: key.createdAt.toISOString(),
					})),
				},
				200,
			);
		},
	)

	.delete(
		"/:keyId",
		describeRoute({
			description: "Revoke one of the signed-in user's API keys.",
			security: [{ bearerAuth: [] }],
			responses: { 204: { description: "Revoked" }, 404: { description: "Not found" } },
		}),
		validator("param", ApiKeyParams),
		async (c) => {
			try {
				await auth.api.deleteApiKey({ headers: c.req.raw.headers, body: { keyId: c.req.valid("param").keyId } });
			} catch (error) {
				if (error instanceof APIError && error.status === "NOT_FOUND")
					return c.json({ error: "api_key_not_found", message: "API key not found" }, 404);
				throw error;
			}

			return c.body(null, 204);
		},
	);

export default app;
