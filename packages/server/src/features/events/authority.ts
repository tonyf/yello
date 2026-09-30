import { db } from "@server/db";
import { agentCapabilityGrant } from "@server/db/schema";
import type { AgentAuthType } from "@server/features/auth/middleware";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { createMiddleware } from "hono/factory";

/** Event arguments have no constraint evaluator yet. Only current unrestricted grants authorize them. */
export function eventCapabilityCondition(runtimeId: string, now = new Date()) {
	return and(
		eq(agentCapabilityGrant.agentId, runtimeId),
		eq(agentCapabilityGrant.capability, "events:subscribe"),
		eq(agentCapabilityGrant.status, "active"),
		or(isNull(agentCapabilityGrant.expiresAt), gt(agentCapabilityGrant.expiresAt, now)),
		or(
			isNull(agentCapabilityGrant.constraints),
			eq(agentCapabilityGrant.constraints, "null"),
			eq(agentCapabilityGrant.constraints, "{}"),
		),
	);
}

/** Recheck database authority, including narrowing that occurred after session resolution. */
export const requireEventAuthority = createMiddleware<{ Variables: AgentAuthType }>(async (c, next) => {
	const [grant] = await db
		.select({ id: agentCapabilityGrant.id })
		.from(agentCapabilityGrant)
		.where(eventCapabilityCondition(c.get("agentSession").agent.id))
		.limit(1);

	if (!grant) return c.json({ error: "event_authority_unavailable" }, 403);
	await next();
});
