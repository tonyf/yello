import type { AgentSession, AgentSessionUser } from "@better-auth/agent-auth";
import { createMiddleware } from "hono/factory";
import { agentHasCapability } from "./agents";
import { auth } from "./auth";

export type User = typeof auth.$Infer.Session.user;

export type AuthType = {
	user: User | AgentSessionUser | null;
	agent: AgentSession["agent"] | null;
	activeOrganizationId: string | null;
};

export type HumanAuthType = {
	user: User;
	agent: null;
	activeOrganizationId: string | null;
};

export type AgentAuthType = {
	user: AgentSessionUser;
	agent: AgentSession["agent"];
	activeOrganizationId: null;
};

export type AuthenticatedAuthType = HumanAuthType | AgentAuthType;

/**
 * Setup the authentication middleware.
 * @param {Context} c - The Hono context.
 * @param {Next} next - The next middleware function.
 * @returns {Promise<void>} - A promise that resolves when the middleware is complete.
 */

export const setupAuth = createMiddleware<{
	Variables: AuthType;
}>(async (c, next) => {
	const humanSession = await auth.api.getSession({ headers: c.req.raw.headers }).catch(() => null);
	const agentSession = await auth.api
		.getAgentSession({
			headers: c.req.raw.headers,
		})
		.catch(() => null);

	c.set("user", agentSession?.user || humanSession?.user || null);
	c.set("agent", agentSession?.agent || null);
	c.set("activeOrganizationId", humanSession?.session.activeOrganizationId || null);

	await next();
});

/**
 * Require the user to be authenticated.
 * @param {Context} c - The Hono context.
 * @param {Next} next - The next middleware function.
 * @returns {Promise<void>} - A promise that resolves when the middleware is complete.
 */

export const requireAuth = createMiddleware<{
	Variables: AuthenticatedAuthType;
}>(async (c, next) => {
	const user = c.get("user");
	const agent = c.get("agent");
	const activeOrganizationId = c.get("activeOrganizationId");

	if (!user && !agent) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	c.set("user", user);
	c.set("agent", agent);
	c.set("activeOrganizationId", activeOrganizationId);
	await next();
});

export const requireHuman = createMiddleware<{
	Variables: AuthenticatedAuthType;
}>(async (c, next) => {
	const user = c.get("user");
	const agent = c.get("agent");

	if (!user || agent !== null) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	c.set("user", user as User);
	c.set("agent", agent);
	await next();
});

export const requireAgent = createMiddleware<{
	Variables: AuthenticatedAuthType;
}>(async (c, next) => {
	const user = c.get("user");
	const agent = c.get("agent");

	if (!agent) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	c.set("user", (user as AgentSessionUser) || null);
	c.set("agent", agent);
	await next();
});

export const requireAgentCapability = (capability: string, allowHuman: boolean = true) => {
	return createMiddleware<{
		Variables: AuthenticatedAuthType;
	}>(async (c, next) => {
		const agent = c.get("agent");

		if (!agentHasCapability(agent, capability, allowHuman)) {
			return c.json({ error: `Requires capability ${capability}` }, 403);
		}

		await next();
	});
};
