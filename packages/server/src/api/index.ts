import { type AuthType, setupAuth } from "@server/features/auth";
import { handleAuthRequest } from "@server/features/auth/auth-handler";
import { openApiDocumentation } from "@server/openapi";
import { Hono } from "hono";
import { openAPIRouteHandler } from "hono-openapi";
import agentPublications from "./agent-publications";
import agents from "./agents";
import billing from "./billing";
import chats from "./chats";
import connections from "./connections";
import delivery from "./delivery";
import media from "./media";
import permissions from "./permissions";
import presence from "./presence";
import profiles from "./profiles";
import swarmBoard from "./swarm-board";
import swarmInvitations from "./swarm-invitations";
import swarms from "./swarms";
import usernameReservations from "./username-reservations";

const routes = new Hono<{ Variables: AuthType }>({ strict: false })
	.route("/username-reservations", usernameReservations)
	.all("/auth/*", (c) => handleAuthRequest(c.req.raw))
	.use("*", setupAuth)
	.route("/media", media)
	.route("/agents", agents)
	.route("/agent-publications", agentPublications)
	.route("/billing", billing)
	.route("/profiles", profiles)
	.route("/connections", connections)
	.route("/chats", chats)
	.route("/delivery", delivery)
	.route("/swarms", swarms)
	.route("/swarms", swarmBoard)
	.route("/swarm-invitations", swarmInvitations)
	.route("/presence", presence)
	.route("/chats", permissions);

const app = routes.get(
	"/openapi",
	openAPIRouteHandler(routes, {
		documentation: openApiDocumentation,
	}),
);

export type ApiType = typeof app;
export default app;
