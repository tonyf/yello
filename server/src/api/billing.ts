import { eq, and } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "@/db";
import { member, organization } from "@/db/schema";
import type { AuthType, AuthenticatedAuthType } from "@/lib/auth";
import { requireAuth } from "@/lib/auth";
import { stripeClient } from "@/lib/stripe";
import credits from "./credits";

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

const billingEmail = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get("/", async (c) => {
		const user = c.get("user");
		const session = c.get("session");
		const orgId = session.activeOrganizationId;

		if (!orgId) {
			return c.json({ error: "No active organization" }, 400);
		}

		const org = await getOrgAsAdmin(user.id, orgId);
		if (!org) {
			return c.json({ error: "Forbidden" }, 403);
		}

		if (!org.stripeCustomerId) {
			return c.json({ email: null });
		}

		const customer = await stripeClient.customers.retrieve(org.stripeCustomerId);
		if (customer.deleted) {
			return c.json({ email: null });
		}

		return c.json({ email: customer.email });
	})
	.put("/", async (c) => {
		const user = c.get("user");
		const session = c.get("session");
		const orgId = session.activeOrganizationId;

		if (!orgId) {
			return c.json({ error: "No active organization" }, 400);
		}

		const org = await getOrgAsAdmin(user.id, orgId);
		if (!org) {
			return c.json({ error: "Forbidden" }, 403);
		}

		if (!org.stripeCustomerId) {
			return c.json({ error: "Organization has no billing account" }, 400);
		}

		const body = await c.req.json();
		const email = body?.email;

		if (!email || typeof email !== "string") {
			return c.json({ error: "A valid email is required" }, 400);
		}

		await stripeClient.customers.update(org.stripeCustomerId, { email });

		return c.json({ email });
	});

const app = new Hono<{ Variables: AuthType }>()
	.get("/plans", async (c) => {
		const prices = await stripeClient.prices.list({
			active: true,
			expand: ["data.product"],
			type: "recurring",
		});

		const plans = prices.data
			.filter((price) => {
				const product = price.product;
				return typeof product === "object" && product.active;
			})
			.map((price) => {
				const product = price.product as import("stripe").Stripe.Product;
				return {
					name: (product.metadata.plan_name || product.name).toLowerCase(),
					priceId: price.id,
					...(product.metadata.annual_price_id && {
						annualDiscountPriceId: product.metadata.annual_price_id,
					}),
					...(product.metadata.limits && {
						limits: JSON.parse(product.metadata.limits),
					}),
					...(product.metadata.free_trial_days && {
						freeTrial: {
							days: Number.parseInt(product.metadata.free_trial_days, 10),
						},
					}),
				};
			});

		return c.json(plans);
	})
	.route("/billing-email", billingEmail)
	.route("/credits", credits);

export default app;
