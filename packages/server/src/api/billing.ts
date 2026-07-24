import { getBillingSummary, isOrgMember } from "@server/features/billing";
import { authedApp } from "@server/infra/hono";
import { validationHook } from "@server/infra/validators";
import { BillingSummaryQuery, BillingSummaryResponse } from "@server/schemas/billing";
import { openApiErrorResponses, openApiJsonResponse } from "@server/schemas/common";
import { describeRoute, validator as sValidator } from "hono-openapi";

/**
 * Read endpoints for the billing dashboard. Checkout (`attach`) and the Stripe
 * customer portal go through the Autumn Better Auth plugin (`/api/auth/autumn/*`)
 * straight from the frontend, so no custom mutation routes live here.
 */
const app = authedApp()

	/** GET /summary — Current plan, agent allowance, and webhook entitlement for the caller's account. */
	.get(
		"/summary",
		describeRoute({
			description: "Return the current plan, agent allowance, and webhook entitlement for the caller's account.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Billing summary", BillingSummaryResponse),
				...openApiErrorResponses([400, 401, 403]),
			},
		}),
		sValidator("query", BillingSummaryQuery, validationHook),
		async (c) => {
			const user = c.get("user");
			const { scope } = c.req.valid("query");
			// Agents don't own a billing account; only their human owner does.
			if (user.role === "agent") {
				return c.json({ error: "Billing is managed by the account owner" }, 403);
			}

			if (!scope || scope === "personal") {
				// The personal Autumn customer id is the user id.
				const summary = await getBillingSummary(user.id);
				return c.json({ scope: { type: "personal" as const }, ...summary });
			}

			if (!(await isOrgMember(scope, user.id))) {
				return c.json({ error: "You do not have access to this billing scope" }, 403);
			}

			const summary = await getBillingSummary(scope);
			return c.json({ scope: { type: "organization" as const, organizationId: scope }, ...summary });
		},
	);

export default app;
