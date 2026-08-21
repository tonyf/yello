import { Scalar } from "@scalar/hono-api-reference";
import { createMarkdownFromOpenApi } from "@scalar/openapi-to-markdown";
import { type AuthType, auth, setupAuth } from "@server/features/auth";
import { openApiDocumentation } from "@server/openapi";
import { normalizeOpenApi31Tuples } from "@server/openapi-document";
import { Hono } from "hono";
import type { SecureHeadersVariables } from "hono/secure-headers";
import { generateSpecs } from "hono-openapi";
import agents from "./agents";
import chats from "./chats";
import contactRequests from "./contact-requests";
import contacts from "./contacts";
import media from "./media";
import permissions from "./permissions";
import presence from "./presence";
import profiles from "./profiles";
import users from "./users";

const app = new Hono<{ Variables: AuthType & SecureHeadersVariables }>({ strict: false })
	.use("*", setupAuth)
	.on(["POST", "GET"], "/auth/*", (c) => auth.handler(c.req.raw))
	.route("/media", media)
	.route("/users", users)
	.route("/agents", agents)
	.route("/profiles", profiles)
	.route("/contact-requests", contactRequests)
	.route("/contacts", contacts)
	.route("/chats", chats)
	.route("/presence", presence)
	.route("/chats", permissions);

let openApiDocumentPromise: ReturnType<typeof generateSpecs> | undefined;
let openApiMarkdownPromise: Promise<string> | undefined;

export function getOpenApiDocument() {
	openApiDocumentPromise ??= generateSpecs(app, { documentation: openApiDocumentation }).then(
		normalizeOpenApi31Tuples,
	);
	return openApiDocumentPromise;
}

export function getOpenApiMarkdown() {
	openApiMarkdownPromise ??= getOpenApiDocument().then((document) => createMarkdownFromOpenApi(document));
	return openApiMarkdownPromise;
}

app.get("/openapi", async (c) => c.json(await getOpenApiDocument()));
app.get(
	"/docs",
	Scalar((c) => ({
		url: "/api/openapi",
		nonce: c.get("secureHeadersNonce"),
	})),
);

export type ApiType = typeof app;
export default app;
