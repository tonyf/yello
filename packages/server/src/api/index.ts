import "dotenv/config";
import { Scalar } from "@scalar/hono-api-reference";
import { setupAuth } from "@server/lib/auth/auth";
import { apiApp } from "@server/lib/platform/hono";
import { openApiDocumentation } from "@server/openapi";
import { openAPIRouteHandler } from "hono-openapi";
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

const app = apiApp({ strict: false });

const routes = app
	.get(
		"/openapi",
		openAPIRouteHandler(app, {
			documentation: openApiDocumentation,
			exclude: ["/openapi", "/docs"],
			includeEmptyPaths: true,
		}),
	)
	.get(
		"/docs",
		Scalar({
			url: "/openapi",
			pageTitle: "Yello API Reference",
		}),
	)
	.route("/presence", presenceLeaseRoutes)
	.use("*", setupAuth)
	.route("/auth", auth)
	.route("/device-auth", deviceAuth)
	.route("/signup-invites", signupInvites)
	.route("/directory", directory)
	.route("/agents", agents)
	.route("/users", users)
	.route("/profiles", profiles)
	.route("/contact-requests", contactRequests)
	.route("/contacts", contacts)
	.route("/chats", chats)
	.route("/presence", presenceAuthenticatedRoutes)
	.route("/chats", permissions)
	.route("/permission-requests", permissionRequests)
	.route("/agent-runtimes", agentRuntimes)
	.route("/webhook-endpoints", webhookEndpoints)
	.route("/billing", billing)
	.route("/enroll", enroll);

export type ApiType = typeof routes;
export default routes;
