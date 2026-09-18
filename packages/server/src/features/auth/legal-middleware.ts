import { db } from "@server/db";
import { hasAcceptedTerms, legalPublished, legalScope } from "@server/features/legal";
import { createMiddleware } from "hono/factory";
import type { AuthType } from "./middleware";

/** Auth account maintenance and billing cancellation are mounted outside this
 * guard. Deletion also remains available to users who decline revised terms.
 */
export const requireLegalAcceptance = createMiddleware<{ Variables: AuthType }>(async (c, next) => {
	if (!legalPublished() || !c.get("user") || c.req.method === "DELETE") return next();
	const agentSession = c.get("agentSession");
	const userId = agentSession?.userId ?? c.get("user")?.id;

	if (!userId) return c.json({ error: "Unauthorized" }, 401);
	let organizationId = c.get("activeOrganizationId");

	if (agentSession) {
		const profile = await db.query.agentProfile.findFirst({
			where: { agentAuthId: { eq: agentSession.agent.id }, userId: { eq: userId } },
			columns: { organizationId: true },
		});

		if (!profile) return c.json({ error: "Unauthorized" }, 401);
		organizationId = profile.organizationId;
	}

	if (!(await hasAcceptedTerms(legalScope(userId, organizationId))))
		return c.json(
			{
				code: "terms_acceptance_required",
				message: "The account owner must review and accept the current Yello Terms at /legal/accept.",
			},
			403,
		);

	return next();
});
