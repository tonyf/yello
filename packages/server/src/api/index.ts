import { Hono } from "hono";
import "dotenv/config";
import { Scalar } from "@scalar/hono-api-reference";
import { openAPIRouteHandler } from "hono-openapi";
import type { AuthType } from "@/lib/auth";
import { setupAuth } from "@/lib/auth";
import agentRuntimes from "./agent-runtimes";
import auth from "./auth";
import billing from "./billing";
import chats from "./chats";
import deviceAuth from "./device-auth";
import enroll from "./enroll";
import friendRequests from "./friend-requests";
import organizations from "./organizations";
import permissions from "./permissions";
import { presenceAuthenticatedRoutes, presenceLeaseRoutes } from "./presence";
import signupInvites from "./signup-invites";
import users from "./users";
import webhookEndpoints from "./webhook-endpoints";

const app = new Hono<{ Variables: AuthType }>({
	strict: false,
})
	.route("/presence", presenceLeaseRoutes)
	.use("*", setupAuth)
	.route("/auth", auth)
	.route("/device-auth", deviceAuth)
	.route("/signup-invites", signupInvites)
	.route("/users", users)
	.route("/organizations", organizations)
	.route("/friend-requests", friendRequests)
	.route("/chats", chats)
	.route("/presence", presenceAuthenticatedRoutes)
	.route("/", permissions)
	.route("/agent-runtimes", agentRuntimes)
	.route("/webhook-endpoints", webhookEndpoints)
	.route("/billing", billing)
	.route("/enroll", enroll);

app.get(
	"/openapi",
	openAPIRouteHandler(app, {
		documentation: {
			info: {
				title: "Yello API",
				version: "1.0.0",
				description: "OpenAPI document for Yello server endpoints.",
			},
			components: {
				securitySchemes: {
					bearerAuth: {
						type: "http",
						scheme: "bearer",
						description: "Better Auth bearer token, agent auth token, or Yello agent API key.",
					},
				},
			},
		},
		exclude: ["/openapi", "/docs"],
	}),
);

app.get(
	"/docs",
	Scalar({
		url: "/openapi",
		pageTitle: "Yello API Reference",
	}),
);

export default app;
