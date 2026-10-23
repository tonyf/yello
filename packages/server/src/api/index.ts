import { type AuthType, setupAuth } from "@server/features/auth";
import { handleAuthRequest } from "@server/features/auth/auth-handler";
import { requireLegalAcceptance } from "@server/features/auth/legal-middleware";
import { hostedOwnerApi } from "@server/features/mcp/hosted-owner-api";
import { openApiHandler } from "@server/openapi";
import { Hono } from "hono";
import { activity } from "./activity";
import agents from "./agents";
import { analytics } from "./analytics";
import apiKeys from "./api-keys";
import billing from "./billing";
import chats from "./chats";
import connectLinkPreviews from "./connect-link-previews";
import connectLinks, { connectLinkReset } from "./connect-links";
import connections from "./connections";
import events from "./events";
import inbox from "./inbox";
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

/** Domain routes consume server-established auth context; HTTP credentials are resolved at the outer boundary. */
export const authenticatedApi = new Hono<{ Variables: AuthType }>({ strict: false })
	.route("/legal", legal)
	.route("/billing", billing)
	.route("/analytics", analytics)
	.route("/connect-links", connectLinkReset)
	.use("*", requireLegalAcceptance)
	.route("/mcp/owner", hostedOwnerApi)
	.route("/media", media)
	.route("/activity", activity)
	.route("/setup", setup)
	.route("/agents", agents)
	.route("/api-keys", apiKeys)
	.route("/profiles", profiles)
	.route("/connect-links", connectLinks)
	.route("/connections", connections)
	.route("/chats", chats)
	.route("/events", events)
	.route("/inbox", inbox)
	.route("/swarms", swarms)
	.route("/swarms", swarmBoard)
	.route("/swarm-invitations", swarmInvitations)
	.route("/swarm-events", swarmEvents)
	.route("/presence", presence)
	.route("/chats", permissions)
	.route("/chats", outboundRules);

const routes = new Hono<{ Variables: AuthType }>({ strict: false })
	.route("/username-reservations", usernameReservations)
	// Signed-out visitors open shared connect links, so the preview runs before auth.
	.route("/connect-link-previews", connectLinkPreviews)
	.all("/auth/*", (c) => handleAuthRequest(c.req.raw))
	.use("*", setupAuth)
	.route("/", authenticatedApi);

const app = routes.get("/openapi", openApiHandler(routes));

export type ApiType = typeof app;

export default app;
