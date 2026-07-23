import type { AuthType } from "@server/features/auth/auth";
import { createMiddleware } from "hono/factory";

/**
 * Require an authenticated human account backed by a normal Better Auth session.
 *
 * Agent users must never be able to turn an API key, delegated runtime credential,
 * or agent-owned browser session into a new unrestricted device session. Synthetic
 * API-key sessions are excluded as well so this boundary keeps its browser-session
 * semantics if human-scoped API keys are introduced later.
 */
export const requireHumanSession = createMiddleware<{
	Variables: AuthType;
}>(async (c, next) => {
	const session = c.get("session");
	const user = c.get("user");
	const agentSession = c.get("agentSession");

	if (!session || !user) {
		return c.json({ error: "Unauthorized" }, 401);
	}

	if (
		user.role === "agent" ||
		agentSession ||
		session.id.startsWith("apikey:") ||
		session.id.startsWith("agent-auth:")
	) {
		return c.json({ error: "A human account session is required" }, 403);
	}

	await next();
});
