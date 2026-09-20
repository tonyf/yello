import { db } from "@server/db";
import { autumn } from "@server/features/billing";
import { requireOpenBillingScope } from "@server/features/billing-closure";
import { hasAcceptedTerms, legalScope } from "@server/features/legal";
import { requireSeatPurchase } from "@server/features/organization-seats";
import { BILLING_FEATURE_IDS, BILLING_PLAN_IDS, BILLING_PLANS } from "@server/protocol/billing";
import { autumn as autumnPlugin } from "autumn-js/better-auth";
import { APIError, createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import { z } from "zod";

const planChange = z.strictObject({
	successUrl: z.string().url().optional(),
	planId: z.enum([BILLING_PLAN_IDS.free, BILLING_PLAN_IDS.standard, BILLING_PLAN_IDS.org]),
	featureQuantities: z
		.array(
			z.strictObject({
				featureId: z.literal(BILLING_FEATURE_IDS.seats),
				quantity: z.number().int().min(BILLING_PLANS.org.minimumSeats).max(Number.MAX_SAFE_INTEGER),
			}),
		)
		.length(1)
		.optional(),
});

/** Keep the Autumn client contract, but own authorization and purchasable inputs.
 * Do not expose alternative mutation endpoints that bypass the seat lock.
 */
export function billingPlugin() {
	const base = autumnPlugin({ customerScope: "user_and_organization" });

	function changeEndpoint(operation: "attach" | "updateSubscription") {
		return createAuthEndpoint(`/autumn/${operation}`, { method: "POST", body: planChange }, async (ctx) => {
			const session = await getSessionFromCtx(ctx);

			if (!session) throw new APIError("UNAUTHORIZED");

			if ("agentSession" in ctx.context && ctx.context.agentSession)
				throw new APIError("FORBIDDEN", { message: "Human account required" });
			const organizationId = session.session.activeOrganizationId;

			if (!(await hasAcceptedTerms(legalScope(session.user.id, organizationId))))
				throw new APIError("FORBIDDEN", {
					message: "Review the current Terms at /legal/accept before purchasing.",
				});
			const params = { ...ctx.body, customerId: organizationId ?? session.user.id };
			const seats = params.featureQuantities?.[0]?.quantity;

			if (params.planId === BILLING_PLAN_IDS.org && seats === undefined)
				throw new APIError("BAD_REQUEST", { message: "Choose the number of seats before purchasing Teams." });

			if (params.planId !== BILLING_PLAN_IDS.org && seats !== undefined)
				throw new APIError("BAD_REQUEST", { message: "Seats require the Teams plan." });

			const purchase = () =>
				operation === "attach" ? autumn.billing.attach(params) : autumn.billing.update(params);

			return ctx.json(
				await db.transaction(async (tx) => {
					await requireOpenBillingScope(tx, params.customerId);

					if (!organizationId) return purchase();

					const membership = await tx.query.member.findFirst({
						where: { userId: { eq: session.user.id }, organizationId: { eq: organizationId } },
					});

					if (!membership?.role.split(",").some((role) => role === "owner" || role === "admin"))
						throw new APIError("FORBIDDEN", {
							message: "Only organization owners and admins can change billing.",
						});

					if (params.planId !== BILLING_PLAN_IDS.org || seats === undefined)
						throw new APIError("BAD_REQUEST", { message: "Organizations require the Teams plan." });
					await requireSeatPurchase(tx, organizationId, seats);

					return purchase();
				}),
			);
		});
	}

	return {
		...base,
		endpoints: {
			getOrCreateCustomer: base.endpoints.getOrCreateCustomer,
			listPlans: base.endpoints.listPlans,
			listEvents: base.endpoints.listEvents,
			aggregateEvents: base.endpoints.aggregateEvents,
			previewAttach: base.endpoints.previewAttach,
			previewUpdateSubscription: base.endpoints.previewUpdateSubscription,
			openCustomerPortal: createAuthEndpoint(
				"/autumn/openCustomerPortal",
				{ method: "POST", body: z.strictObject({ returnUrl: z.string().url().optional() }) },
				async (ctx) => {
					const session = await getSessionFromCtx(ctx);

					if (!session) throw new APIError("UNAUTHORIZED");

					if ("agentSession" in ctx.context && ctx.context.agentSession)
						throw new APIError("FORBIDDEN", { message: "Human account required" });

					const organizationId = z
						.object({ activeOrganizationId: z.string().nullable().optional() })
						.safeParse(session.session).data?.activeOrganizationId;

					if (organizationId) {
						const membership = await db.query.member.findFirst({
							where: { userId: { eq: session.user.id }, organizationId: { eq: organizationId } },
						});

						if (!membership?.role.split(",").some((role) => role === "owner" || role === "admin"))
							throw new APIError("FORBIDDEN", {
								message: "Only organization owners and admins can manage billing.",
							});
					}

					return ctx.json(
						await autumn.billing.openCustomerPortal({
							customerId: organizationId ?? session.user.id,
							...ctx.body,
						}),
					);
				},
			),
			attach: changeEndpoint("attach"),
			updateSubscription: changeEndpoint("updateSubscription"),
		},
	};
}
