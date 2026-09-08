import { type AuthType, auth, setupAuth } from "@server/features/auth";
import { openApiDocumentation } from "@server/openapi";
import { Hono } from "hono";
import { openAPIRouteHandler } from "hono-openapi";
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

const routes = new Hono<{ Variables: AuthType }>({ strict: false })
	.all("/auth/*", (c) => auth.handler(c.req.raw))
	.use("*", setupAuth)
	.route("/media", media)
	.route("/agents", agents)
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
