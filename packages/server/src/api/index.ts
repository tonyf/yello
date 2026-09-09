import { type AuthType, auth, setupAuth } from "@server/features/auth";
import { guardUsernameClaim, RESERVATION_COOKIE } from "@server/features/auth/username-reservations";
import { openApiDocumentation } from "@server/openapi";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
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
import usernameReservations from "./username-reservations";

const routes = new Hono<{ Variables: AuthType }>({ strict: false })
	.route("/username-reservations", usernameReservations)
	.all("/auth/*", async (c) => {
		try {
			const token = getCookie(c, RESERVATION_COOKIE);
			const isUpdate = c.req.method === "POST" && c.req.path.replace(/\/+$/, "") === "/api/auth/update-user";
			const session = token && isUpdate ? await auth.api.getSession({ headers: c.req.raw.headers }) : null;
			return await guardUsernameClaim(
				c.req.raw,
				(request) => auth.handler(request),
				token && session ? { token, userId: session.user.id } : undefined,
			);
		} catch (error) {
			if (error instanceof HTTPException) return c.json({ message: error.message }, error.status);
			throw error;
		}
	})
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
