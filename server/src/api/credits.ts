import { and, count, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { vValidator } from "@hono/valibot-validator";
import * as v from "valibot";
import { db } from "@/db";
import { autoRechargeConfig, creditTransaction, member, organization } from "@/db/schema";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { requireAuth } from "@/lib/auth";
import { getBalance } from "@/lib/credits";
import { buildPaginatedResponse, paginateQuery, parsePaginationParams } from "@/lib/pagination";
import { stripeClient } from "@/lib/stripe";
import { validationHook } from "@/lib/validators";

const WEB_URL = process.env.WEB_URL || "http://localhost:5173";
const MIN_PURCHASE_CENTS = 500;

async function getOrgAsAdmin(userId: string, orgId: string) {
	const [membership] = await db
		.select({ role: member.role })
		.from(member)
		.where(and(eq(member.userId, userId), eq(member.organizationId, orgId)));

	if (!membership || !["owner", "admin"].includes(membership.role)) {
		return null;
	}

	const [org] = await db
		.select()
		.from(organization)
		.where(eq(organization.id, orgId));

	return org ?? null;
}

async function getOrgMember(userId: string, orgId: string) {
	const [membership] = await db
		.select({ role: member.role })
		.from(member)
		.where(and(eq(member.userId, userId), eq(member.organizationId, orgId)));

	return membership ?? null;
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const purchaseBody = v.object({
	amountCents: v.pipe(
		v.number("Amount is required"),
		v.integer("Amount must be a whole number"),
		v.minValue(MIN_PURCHASE_CENTS, `Minimum purchase is $${MIN_PURCHASE_CENTS / 100}`),
	),
});

const autoRechargeBody = v.object({
	enabled: v.boolean(),
	thresholdCents: v.optional(
		v.pipe(v.number(), v.integer(), v.minValue(100)),
	),
	rechargeAmountCents: v.optional(
		v.pipe(v.number(), v.integer(), v.minValue(MIN_PURCHASE_CENTS)),
	),
});

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	// GET /credits — current balance
	.get("/", async (c) => {
		const user = c.get("user");
		const session = c.get("session");
		const orgId = session.activeOrganizationId;
		if (!orgId) return c.json({ error: "No active organization" }, 400);

		const membership = await getOrgMember(user.id, orgId);
		if (!membership) return c.json({ error: "Forbidden" }, 403);

		const balance = await getBalance(orgId);
		return c.json({
			balanceCents: balance.balanceCents,
			balanceDollars: balance.balanceCents / 100,
			lifetimeCreditsCents: balance.lifetimeCreditsCents,
			lifetimeDebitsCents: balance.lifetimeDebitsCents,
		});
	})

	// GET /credits/transactions — paginated history
	.get("/transactions", async (c) => {
		const user = c.get("user");
		const session = c.get("session");
		const orgId = session.activeOrganizationId;
		if (!orgId) return c.json({ error: "No active organization" }, 400);

		const membership = await getOrgMember(user.id, orgId);
		if (!membership) return c.json({ error: "Forbidden" }, 403);

		const pagination = parsePaginationParams(c);

		const where = eq(creditTransaction.organizationId, orgId);

		const [{ total }] = await db
			.select({ total: count() })
			.from(creditTransaction)
			.where(where);

		const rows = await paginateQuery(
			db
				.select()
				.from(creditTransaction)
				.where(where)
				.orderBy(desc(creditTransaction.createdAt))
				.$dynamic(),
			pagination,
		);

		return c.json(buildPaginatedResponse(rows, total, pagination));
	})

	// POST /credits/purchase — create Stripe Checkout for credit purchase
	.post("/purchase", vValidator("json", purchaseBody, validationHook), async (c) => {
		const user = c.get("user");
		const session = c.get("session");
		const orgId = session.activeOrganizationId;
		if (!orgId) return c.json({ error: "No active organization" }, 400);

		const org = await getOrgAsAdmin(user.id, orgId);
		if (!org) return c.json({ error: "Forbidden — admin or owner required" }, 403);

		const { amountCents } = c.req.valid("json");
		const dollars = amountCents / 100;

		const checkoutSession = await stripeClient.checkout.sessions.create({
			mode: "payment",
			customer: org.stripeCustomerId ?? undefined,
			line_items: [
				{
					price_data: {
						currency: "usd",
						unit_amount: amountCents,
						product_data: {
							name: `$${dollars.toFixed(2)} Compute Credits`,
							description: `Add $${dollars.toFixed(2)} in compute credits to ${org.name}`,
						},
					},
					quantity: 1,
				},
			],
			metadata: {
				orgId,
				type: "credit_purchase",
				amountCents: String(amountCents),
			},
			success_url: `${WEB_URL}/dashboard/billing?credit_purchase=success`,
			cancel_url: `${WEB_URL}/dashboard/billing`,
		});

		return c.json({ checkoutUrl: checkoutSession.url });
	})

	// GET /credits/auto-recharge — current config
	.get("/auto-recharge", async (c) => {
		const user = c.get("user");
		const session = c.get("session");
		const orgId = session.activeOrganizationId;
		if (!orgId) return c.json({ error: "No active organization" }, 400);

		const org = await getOrgAsAdmin(user.id, orgId);
		if (!org) return c.json({ error: "Forbidden — admin or owner required" }, 403);

		const [config] = await db
			.select()
			.from(autoRechargeConfig)
			.where(eq(autoRechargeConfig.organizationId, orgId));

		if (!config) {
			return c.json({
				enabled: false,
				thresholdCents: 1000,
				rechargeAmountCents: 5000,
				hasPaymentMethod: false,
			});
		}

		return c.json({
			enabled: config.enabled,
			thresholdCents: config.thresholdCents,
			rechargeAmountCents: config.rechargeAmountCents,
			hasPaymentMethod: !!config.stripePaymentMethodId,
		});
	})

	// PUT /credits/auto-recharge — update settings
	.put("/auto-recharge", vValidator("json", autoRechargeBody, validationHook), async (c) => {
		const user = c.get("user");
		const session = c.get("session");
		const orgId = session.activeOrganizationId;
		if (!orgId) return c.json({ error: "No active organization" }, 400);

		const org = await getOrgAsAdmin(user.id, orgId);
		if (!org) return c.json({ error: "Forbidden — admin or owner required" }, 403);

		const body = c.req.valid("json");

		const [existing] = await db
			.select()
			.from(autoRechargeConfig)
			.where(eq(autoRechargeConfig.organizationId, orgId));

		if (existing) {
			const [updated] = await db
				.update(autoRechargeConfig)
				.set({
					enabled: body.enabled,
					...(body.thresholdCents !== undefined && { thresholdCents: body.thresholdCents }),
					...(body.rechargeAmountCents !== undefined && { rechargeAmountCents: body.rechargeAmountCents }),
				})
				.where(eq(autoRechargeConfig.id, existing.id))
				.returning();

			return c.json({
				enabled: updated.enabled,
				thresholdCents: updated.thresholdCents,
				rechargeAmountCents: updated.rechargeAmountCents,
				hasPaymentMethod: !!updated.stripePaymentMethodId,
			});
		}

		const id = crypto.randomUUID();
		const [created] = await db
			.insert(autoRechargeConfig)
			.values({
				id,
				organizationId: orgId,
				enabled: body.enabled,
				thresholdCents: body.thresholdCents ?? 1000,
				rechargeAmountCents: body.rechargeAmountCents ?? 5000,
				stripeCustomerId: org.stripeCustomerId ?? null,
			})
			.returning();

		return c.json({
			enabled: created.enabled,
			thresholdCents: created.thresholdCents,
			rechargeAmountCents: created.rechargeAmountCents,
			hasPaymentMethod: false,
		});
	})

	// POST /credits/auto-recharge/setup-payment — save a payment method via Stripe Checkout
	.post("/auto-recharge/setup-payment", async (c) => {
		const user = c.get("user");
		const session = c.get("session");
		const orgId = session.activeOrganizationId;
		if (!orgId) return c.json({ error: "No active organization" }, 400);

		const org = await getOrgAsAdmin(user.id, orgId);
		if (!org) return c.json({ error: "Forbidden — admin or owner required" }, 403);

		if (!org.stripeCustomerId) {
			return c.json({ error: "Organization has no Stripe customer" }, 400);
		}

		const checkoutSession = await stripeClient.checkout.sessions.create({
			mode: "setup",
			customer: org.stripeCustomerId,
			payment_method_types: ["card"],
			metadata: {
				orgId,
				type: "setup_auto_recharge",
			},
			success_url: `${WEB_URL}/dashboard/billing?setup_payment=success`,
			cancel_url: `${WEB_URL}/dashboard/billing`,
		});

		return c.json({ checkoutUrl: checkoutSession.url });
	});

export default app;
