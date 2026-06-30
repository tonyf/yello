import { Hono } from "hono";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { requireAuth } from "@/lib/auth";
import { getBillingSummary, resolveBillingCustomerId } from "@/lib/billing";

/**
 * Read endpoints for the billing dashboard. Checkout (`attach`) and the Stripe
 * customer portal go through the Autumn Better Auth plugin (`/api/auth/autumn/*`)
 * straight from the frontend, so no custom mutation routes live here.
 */
const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	/** GET /summary — Current plan, agent allowance, and webhook entitlement for the caller's account. */
	.get("/summary", async (c) => {
		const user = c.get("user");
		// Agents don't own a billing account; only their human owner does.
		if (user.role === "agent") {
			return c.json({ error: "Billing is managed by the account owner" }, 403);
		}

		// Bill the active org (matches the Autumn plugin's customerScope:"organization"),
		// falling back to the user's owner org when no org is active on the session.
		const session = c.get("session") as AuthenticatedAuthType["session"] & {
			activeOrganizationId?: string | null;
		};
		const organizationId = session.activeOrganizationId ?? (await resolveBillingCustomerId(user.id));
		if (!organizationId) {
			return c.json({ error: "No billing account found for this user" }, 404);
		}

		const summary = await getBillingSummary(organizationId);
		return c.json({ organizationId, ...summary });
	});

export default app;
