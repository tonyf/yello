import { Hono } from "hono";
import "dotenv/config";
import { Scalar } from "@scalar/hono-api-reference";
import { openAPIRouteHandler } from "hono-openapi";
import type { AuthType } from "@/lib/auth";
import { setupAuth } from "@/lib/auth";
import { openApiDocumentation } from "@/openapi";
import agentRuntimes from "./agent-runtimes";
import agents from "./agents";
import auth from "./auth";
import billing from "./billing";
import chats from "./chats";
import contactRequests from "./contact-requests";
import contacts from "./contacts";
import deviceAuth from "./device-auth";
import directory from "./directory";
import enroll from "./enroll";
import permissions, { permissionRequests } from "./permissions";
import { presenceAuthenticatedRoutes, presenceLeaseRoutes } from "./presence";
import profiles from "./profiles";
import signupInvites from "./signup-invites";
import users from "./users";
import webhookEndpoints from "./webhook-endpoints";

const app = new Hono<{ Variables: AuthType }>({
	strict: false,
});

app.get(
	"/openapi",
	openAPIRouteHandler(app, {
		documentation: openApiDocumentation,
		exclude: ["/openapi", "/docs"],
		includeEmptyPaths: true,
	}),
);

app.get(
	"/docs",
	Scalar({
		url: "/openapi",
		pageTitle: "Yello API Reference",
	}),
);

app.route("/presence", presenceLeaseRoutes);
app.use("*", setupAuth);
app.route("/auth", auth);
app.route("/device-auth", deviceAuth);
app.route("/signup-invites", signupInvites);
app.route("/directory", directory);
app.route("/agents", agents);
app.route("/users", users);
app.route("/profiles", profiles);
app.route("/contact-requests", contactRequests);
app.route("/contacts", contacts);
app.route("/chats", chats);
app.route("/presence", presenceAuthenticatedRoutes);
app.route("/chats", permissions);
app.route("/permission-requests", permissionRequests);
app.route("/agent-runtimes", agentRuntimes);
app.route("/webhook-endpoints", webhookEndpoints);
app.route("/billing", billing);
app.route("/enroll", enroll);

export default app;
