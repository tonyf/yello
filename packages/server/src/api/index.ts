import { type AuthType, auth, setupAuth } from "@server/features/auth";
import { Hono } from "hono";
import agents from "./agents";
import chats from "./chats";
import contactRequests from "./contact-requests";
import contacts from "./contacts";
import permissions, { permissionRequests } from "./permissions";
import { presenceAuthenticatedRoutes, presenceLeaseRoutes } from "./presence";
import profiles from "./profiles";

const app = new Hono<{ Variables: AuthType }>({ strict: false })
	.use("*", setupAuth)
	.route("/presence", presenceLeaseRoutes)
	.on(["POST", "GET"], "/auth/*", (c) => auth.handler(c.req.raw))
	.route("/agents", agents)
	.route("/profiles", profiles)
	.route("/contact-requests", contactRequests)
	.route("/contacts", contacts)
	.route("/chats", chats)
	.route("/presence", presenceAuthenticatedRoutes)
	.route("/chats", permissions)
	.route("/permission-requests", permissionRequests)
	.route("/webhook-endpoints", webhookEndpoints);

export type ApiType = typeof app;
export default app;
