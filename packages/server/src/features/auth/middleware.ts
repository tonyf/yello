import type { AgentSession, AgentSessionUser } from "@better-auth/agent-auth";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { and, eq } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { AGENT_API_KEY_CAPABILITIES, agentHasCapability } from "./agents";
import { auth } from "./auth";

export type User = typeof auth.$Infer.Session.user;

export type AuthType = {
	user: User | AgentSessionUser | null;
	agent: AgentSession["agent"] | null;
	activeOrganizationId: string | null;
	sessionClientId: string | null;
};

export type HumanAuthType = {
	user: User;
	agent: null;
	activeOrganizationId: string | null;
	sessionClientId: string | null;
};

export type AgentAuthType = {
	user: AgentSessionUser;
	agent: AgentSession["agent"];
	activeOrganizationId: null;
	sessionClientId: null;
};

export type AuthenticatedAuthType = HumanAuthType | AgentAuthType;

export async function agentIsPublic(agent: AgentSession["agent"]): Promise<boolean> {
	const row = await db.query.agent.findFirst({
		where: { id: { eq: agent.id }, status: { eq: "active" } },
		columns: { isPublic: true },
	});
	return row?.isPublic === true;
}

function hasActiveBan(user: { banned?: boolean | null; banExpires?: Date | string | null }): boolean {
	if (user.banned !== true) return false;
	if (!user.banExpires) return true;
	return new Date(user.banExpires).getTime() >= Date.now();
}

async function agentOwnerIsUnavailable(userId: string): Promise<boolean> {
	const owner = await db.query.user.findFirst({
		where: { id: { eq: userId } },
		columns: { banned: true, banExpires: true },
	});
	return !owner || hasActiveBan(owner);
}

function apiKeyAgentId(metadata: unknown): string | null {
	let value = metadata;
	if (typeof value === "string") {
		try {
			value = JSON.parse(value);
		} catch {
			return null;
		}
	}
	if (!value || typeof value !== "object") return null;
	const agentId = (value as { agentId?: unknown }).agentId;
	return typeof agentId === "string" && agentId ? agentId : null;
}

export async function resolveAgentApiKey(key: string) {
	const result = await auth.api.verifyApiKey({ body: { configId: "agent", key } }).catch(() => null);
	const keyRow = result?.valid ? result.key : null;
	const agentId = apiKeyAgentId(keyRow?.metadata);
	if (!keyRow || !agentId) return null;

	const [row] = await db
		.select({ agent: schema.agent, user: schema.user })
		.from(schema.agent)
		.innerJoin(schema.user, eq(schema.agent.userId, schema.user.id))
		.where(
			and(
				eq(schema.agent.id, agentId),
				eq(schema.agent.userId, keyRow.referenceId),
				eq(schema.agent.kind, "persistent"),
				eq(schema.agent.status, "active"),
			),
		)
		.limit(1);
	if (!row || hasActiveBan(row.user)) return null;

	const capabilityGrants = AGENT_API_KEY_CAPABILITIES.map((capability) => ({
		id: `api-key:${keyRow.id}:${capability}`,
		agentId: row.agent.id,
		capability,
		status: "active",
		grantedBy: row.user.id,
		reason: "Persistent agent API key",
		constraints: null,
		expiresAt: keyRow.expiresAt,
		createdAt: keyRow.createdAt,
		updatedAt: keyRow.updatedAt,
	}));

	return {
		user: row.user as AgentSessionUser,
		agent: { ...row.agent, capabilityGrants } as unknown as AgentSession["agent"],
	};
}

/**
 * Setup the authentication middleware.
 * @param {Context} c - The Hono context.
 * @param {Next} next - The next middleware function.
 * @returns {Promise<void>} - A promise that resolves when the middleware is complete.
 */

export const setupAuth = createMiddleware<{
	Variables: AuthType;
}>(async (c, next) => {
	// Better Auth authenticates its own endpoints. Resolving Agent Auth here would
	// consume the JWT's single-use jti before auth.handler verifies it, causing
	// every agent-authenticated /agent/* endpoint to fail as a replay.
	if (
		c.req.path === "/auth" ||
		c.req.path.startsWith("/auth/") ||
		c.req.path === "/api/auth" ||
		c.req.path.startsWith("/api/auth/")
	) {
		await next();
		return;
	}

	const agentApiKey = c.req.header("x-api-key");
	if (agentApiKey) {
		const principal = await resolveAgentApiKey(agentApiKey);
		c.set("user", principal?.user ?? null);
		c.set("agent", principal?.agent ?? null);
		c.set("activeOrganizationId", null);
		c.set("sessionClientId", null);
		await next();
		return;
	}
	const humanSession = await auth.api.getSession({ headers: c.req.raw.headers }).catch(() => null);
	const agentSession = await auth.api
		.getAgentSession({
			headers: c.req.raw.headers,
		})
		.catch(() => null);

	if (agentSession) {
		const unavailable = await agentOwnerIsUnavailable(agentSession.user.id);
		c.set("user", unavailable ? null : agentSession.user);
		c.set("agent", unavailable ? null : agentSession.agent);
		c.set("activeOrganizationId", null);
		c.set("sessionClientId", null);
	} else {
		c.set("user", humanSession?.user || null);
		c.set("agent", null);
		c.set("activeOrganizationId", humanSession?.session.activeOrganizationId || null);
		// clientId is a plugin schema field; $Infer does not surface it on the session type.
		c.set("sessionClientId", (humanSession?.session as { clientId?: string | null } | undefined)?.clientId ?? null);
	}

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
