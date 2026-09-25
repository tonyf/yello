import type { GenerateSpecOptions } from "hono-openapi";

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
