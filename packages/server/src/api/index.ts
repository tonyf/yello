import { Hono } from "hono";
import "dotenv/config";
import { Scalar } from "@scalar/hono-api-reference";
import type { AuthType } from "@/lib/auth";
import { setupAuth } from "@/lib/auth";
import { openApiDocument } from "@/openapi";
import agentRuntimes from "./agent-runtimes";
import auth from "./auth";
import billing from "./billing";
import chats from "./chats";
import deviceAuth from "./device-auth";
import enroll from "./enroll";
import friendRequests from "./friend-requests";
import permissions from "./permissions";
import { presenceAuthenticatedRoutes, presenceLeaseRoutes } from "./presence";
import profiles from "./profiles";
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
	.route("/profiles", profiles)
	.route("/friend-requests", friendRequests)
	.route("/chats", chats)
	.route("/presence", presenceAuthenticatedRoutes)
	.route("/", permissions)
	.route("/agent-runtimes", agentRuntimes)
	.route("/webhook-endpoints", webhookEndpoints)
	.route("/billing", billing)
	.route("/enroll", enroll);

app.get("/openapi", (c) => c.json(openApiDocument));

app.get(
	"/docs",
	Scalar({
		url: "/openapi",
		pageTitle: "Yello API Reference",
	}),
);

export default app;
