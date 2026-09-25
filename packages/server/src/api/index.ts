import { type AuthType, setupAuth } from "@server/features/auth";
import { handleAuthRequest } from "@server/features/auth/auth-handler";
import { requireLegalAcceptance } from "@server/features/auth/legal-middleware";
import { openApiDocumentation } from "@server/openapi";
import { Hono } from "hono";
import { openAPIRouteHandler } from "hono-openapi";
import { activity } from "./activity";
import agents from "./agents";
import { analytics } from "./analytics";
import apiKeys from "./api-keys";
import billing from "./billing";
import chats from "./chats";
import connections from "./connections";
import { legal } from "./legal";
import media from "./media";
import outboundRules from "./outbound-rules";
import permissions from "./permissions";
import presence from "./presence";
import profiles from "./profiles";
import { setup } from "./setup";
import swarmBoard from "./swarm-board";
import swarmEvents from "./swarm-events";
import swarmInvitations from "./swarm-invitations";
import swarms from "./swarms";
import usernameReservations from "./username-reservations";

const routes = new Hono<{ Variables: AuthType }>({ strict: false })
	.route("/username-reservations", usernameReservations)
	.all("/auth/*", (c) => handleAuthRequest(c.req.raw))
	.use("*", setupAuth)
	.route("/legal", legal)
	.route("/billing", billing)
	.route("/analytics", analytics)
	.use("*", requireLegalAcceptance)
	.route("/media", media)
	.route("/activity", activity)
	.route("/setup", setup)
	.route("/agents", agents)
	.route("/api-keys", apiKeys)
	.route("/profiles", profiles)
	.route("/connections", connections)
	.route("/chats", chats)
	.route("/swarms", swarms)
	.route("/swarms", swarmBoard)
	.route("/swarm-invitations", swarmInvitations)
	.route("/swarm-events", swarmEvents)
	.route("/presence", presence)
	.route("/chats", permissions)
	.route("/chats", outboundRules);

const app = routes.get(
	"/openapi",
	openAPIRouteHandler(routes, {
		documentation: openApiDocumentation,
	}),
);

export type ApiType = typeof app;

export default app;
