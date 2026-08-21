import { type AuthType, auth, setupAuth } from "@server/features/auth";
import { openApiDocumentation } from "@server/openapi";
import { Hono } from "hono";
import { openAPIRouteHandler } from "hono-openapi";
import agents from "./agents";
import chats from "./chats";
import contactRequests from "./contact-requests";
import contacts from "./contacts";
import media from "./media";
import permissions from "./permissions";
import presence from "./presence";
import profiles from "./profiles";
import users from "./users";

const app = new Hono<{ Variables: AuthType }>({ strict: false })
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

app.get("/openapi", openAPIRouteHandler(app, { documentation: openApiDocumentation }));

export type ApiType = typeof app;
export default app;
