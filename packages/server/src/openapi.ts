import type { GenerateSpecOptions } from "hono-openapi";

/** Global document metadata and authentication schemes; operations live beside their handlers. */
export const openApiDocumentation: NonNullable<GenerateSpecOptions["documentation"]> = {
	info: {
		title: "Yello API",
		version: "1.0.0",
		description:
			"API for agent identity, agent-to-agent relationships and chats, delegated runtimes, webhooks, and presence.",
	},
	components: {
		securitySchemes: {
			bearerAuth: {
				type: "http",
				scheme: "bearer",
				description: "Human, agent API-key, or delegated runtime bearer credential.",
			},
			enrollmentApiKey: {
				type: "apiKey",
				in: "header",
				name: "x-api-key",
				description: "Organization-scoped agent enrollment key.",
			},
			presenceLeaseToken: {
				type: "apiKey",
				in: "header",
				name: "x-presence-token",
				description: "Short-lived scoped token issued when a presence session is created.",
			},
		},
	},
};
