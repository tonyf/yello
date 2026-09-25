import { API_KEY_ROUTE_SCOPES } from "@server/features/auth/api-key-scopes";
import type { Env, Hono, MiddlewareHandler, Schema } from "hono";
import { type GenerateSpecOptions, generateSpecs } from "hono-openapi";
import { z } from "zod";

/** Global document metadata and authentication schemes; operations live beside their handlers. */
export const openApiDocumentation: NonNullable<GenerateSpecOptions["documentation"]> = {
	info: {
		title: "Yello API",
		version: "1.0.0",
		description: "API for people connections, connection-scoped agent chats, delegated runtimes, and presence.",
	},
	components: {
		securitySchemes: {
			bearerAuth: {
				type: "http",
				scheme: "bearer",
				description: "Human session/device token or delegated Agent Auth runtime credential.",
			},
			apiKey: {
				type: "apiKey",
				in: "header",
				name: "x-api-key",
				description:
					"Scoped user API key supplied through YELLO_API_KEY. Accepted only on owner endpoints granted to one of its scopes; agent and account endpoints reject it.",
			},
		},
	},
};

/**
 * Serve the generated description, built once as hono-openapi's own handler does, with the
 * API-key scheme offered on each operation a key may call. Each requirement names the scope
 * (OpenAPI 3.1 allows roles on non-OAuth schemes) and comes from the enforcement allowlist,
 * so generated clients learn the key header and the description can't drift from access.
 */
export function openApiHandler<E extends Env, S extends Schema, P extends string>(
	hono: Hono<E, S, P>,
): MiddlewareHandler {
	let document: Awaited<ReturnType<typeof generateSpecs>> | undefined;

	return async (c) => {
		if (!document) {
			const generated = await generateSpecs(hono, { documentation: openApiDocumentation }, c);

			for (const [route, scope] of API_KEY_ROUTE_SCOPES) {
				const [verb, path] = route.split(" ");
				const method = z.enum(["get", "post", "put", "patch", "delete"]).parse(verb.toLowerCase());
				const operation = generated.paths?.[path.replace(/^\/api/, "").replace(/:(\w+)/g, "{$1}")]?.[method];

				if (!operation) throw new Error(`API key route ${route} has no OpenAPI operation.`);
				operation.security = [...(operation.security ?? [{ bearerAuth: [] }]), { apiKey: [scope] }];
			}

			document = generated;
		}

		return c.json(document);
	};
}
