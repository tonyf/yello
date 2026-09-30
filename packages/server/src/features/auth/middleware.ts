import type { AgentSession, AgentSessionUser } from "@better-auth/agent-auth";
import { db } from "@server/db";
import { API_KEY_HEADER } from "@server/protocol/api-keys";
import type { AgentProfile } from "@server/schemas/agents";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { type AgentCapability, agentHasCapability } from "./agents";
import { authenticateApiKey } from "./api-key-auth";
import { auth } from "./auth";

type User = typeof auth.$Infer.Session.user;

export type AuthType = {
	user: User | AgentSessionUser | null;
	agent: AgentProfile | null;
	agentSession: AgentSession | null;
	activeOrganizationId: string | null;
};

export type HumanAuthType = {
	user: User;
	agent: null;
	agentSession: null;
	activeOrganizationId: string | null;
};

export type AgentAuthType = {
	user: AgentSessionUser;
	agent: AgentProfile;
	agentSession: AgentSession;
	activeOrganizationId: null;
};

export type AuthenticatedAuthType = HumanAuthType | AgentAuthType;

export const setupAuth = createMiddleware<{
	Variables: AuthType;
}>(async (c, next) => {
	if (c.req.header(API_KEY_HEADER) !== undefined) return authenticateApiKey(c, next);

	const humanSession = await auth.api.getSession({ headers: c.req.raw.headers }).catch(() => null);
	const agentSession = await auth.api.getAgentSession({ headers: c.req.raw.headers }).catch(() => null);

	const activeOrganizationId = z
		.object({ activeOrganizationId: z.string().nullable().optional() })
		.safeParse(humanSession?.session).data?.activeOrganizationId;

	c.set("user", agentSession?.user ?? humanSession?.user ?? null);
	c.set("agent", null);
	c.set("agentSession", agentSession);
	c.set("activeOrganizationId", activeOrganizationId ?? null);

	await next();
});

export const requireAuth = createMiddleware<{
	Variables: AuthenticatedAuthType;
}>(async (c, next) => {
	const agentSession = c.get("agentSession");

	if (agentSession) {
		if (!agentSession.userId) return c.json({ error: "Unauthorized" }, 401);
		const boundAgent = c.get("agent");

		const agent = await db.query.agentProfile.findFirst({
			where: {
				...(boundAgent && { id: { eq: boundAgent.id } }),
				agentAuthId: { eq: agentSession.agent.id },
				userId: { eq: agentSession.userId },
			},
		});

		if (!agent) return c.json({ error: "Unauthorized" }, 401);

		c.set("user", agentSession.user);
		c.set("agent", agent);
		c.set("agentSession", agentSession);
		c.set("activeOrganizationId", null);
		await next();

		return;
	}

	const user = c.get("user");

	if (!user) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	await next();
});

export const requireOwnerHuman = createMiddleware<{ Variables: AuthenticatedAuthType }>(async (c, next) => {
	if (c.get("agentSession") || c.get("agent") || (!c.get("user") && c.req.header("authorization")))
		return c.json({ error: "human_required", message: "Only human owners can manage agents" }, 403);
	await next();
});

export const requireHuman = createMiddleware<{
	Variables: HumanAuthType;
}>(async (c, next) => {
	if (!c.get("user") || c.get("agent") !== null) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	await next();
});

export const requireAgent = createMiddleware<{
	Variables: AgentAuthType;
}>(async (c, next) => {
	if (!c.get("agentSession") || !c.get("agent")) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	await next();
});

export const requireAgentCapability = (capability: AgentCapability, allowHuman: boolean = true) => {
	return createMiddleware<{
		Variables: AuthenticatedAuthType;
	}>(async (c, next) => {
		const agentSession = c.get("agentSession");

		if (!agentSession) {
			if (!allowHuman) return c.json({ error: `Requires capability ${capability}` }, 403);
			await next();

			return;
		}

		if (!agentHasCapability(agentSession.agent, capability)) {
			return c.json({ error: `Requires capability ${capability}` }, 403);
		}

		await next();
	});
};
