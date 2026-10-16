import { auth } from "@server/features/auth/auth";
import type { AuthType } from "@server/features/auth/middleware";
import { Hono } from "hono";
import { hostedMcpConfig } from "./hosted-config";
import { createHostedOwnerRoutes } from "./hosted-owner-routes";

export const hostedOwnerApi = new Hono<{ Variables: AuthType }>()
	.use("*", async (c, next) => {
		if (!hostedMcpConfig) return c.json({ error: "hosted_mcp_disabled" }, 404);
		await next();
	})
	.route(
		"/",
		createHostedOwnerRoutes(
			{
				api: {
					verifyHostedOwnerFlow: (input) => auth.api.verifyHostedOwnerFlow(input),
					oauth2Consent: (input) => auth.api.oauth2Consent(input),
				},
			},
			{ managed: Boolean(hostedMcpConfig?.gatewayUrl), chatAgents: hostedMcpConfig?.chatAgents },
		),
	);
