import { authenticatedApi } from "@server/api";
import type { AgentAuthType } from "@server/features/auth/middleware";
import { Hono } from "hono";
import { hc } from "hono/client";

/** In-process domain dispatch only. Caller headers never establish or widen this agent context. */
export function createHostedAgentApp(auth: AgentAuthType) {
	return new Hono<{ Variables: AgentAuthType }>({ strict: false })
		.use("*", async (c, next) => {
			c.set("user", auth.user);
			c.set("agent", auth.agent);
			c.set("agentSession", auth.agentSession);
			c.set("activeOrganizationId", null);
			await next();
		})
		.route("/", authenticatedApi);
}

export function createHostedAgentApi(auth: AgentAuthType, signal: AbortSignal, onDispatch: () => void) {
	const app = createHostedAgentApp(auth);

	return hc<typeof app>("https://hosted-api.internal", {
		fetch: (input: RequestInfo | URL, init?: RequestInit) => {
			signal.throwIfAborted();
			onDispatch();

			return app.fetch(new Request(input, { ...init, signal }));
		},
	});
}
