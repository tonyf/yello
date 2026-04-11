import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type Stripe from "stripe";
import { db } from "@/db";
import { autoRechargeConfig, creditTransaction } from "@/db/schema";
import { creditOrg } from "@/lib/credits";
import { stripeClient } from "@/lib/stripe";

const WEBHOOK_SECRET = process.env.STRIPE_CREDITS_WEBHOOK_SECRET ?? "";

const app = new Hono()
	.post("/", async (c) => {
		const signature = c.req.header("stripe-signature");
		if (!signature) {
			return c.json({ error: "Missing stripe-signature header" }, 400);
		}

		let event: Stripe.Event;
		try {
			const body = await c.req.text();
			event = stripeClient.webhooks.constructEvent(body, signature, WEBHOOK_SECRET);
		} catch (err) {
			console.error("Webhook signature verification failed:", err);
			return c.json({ error: "Invalid signature" }, 400);
		}

		switch (event.type) {
			case "checkout.session.completed":
				await handleCheckoutCompleted(event.data.object as Stripe.Checkout.Session);
				break;
			case "payment_intent.succeeded":
				await handlePaymentIntentSucceeded(event.data.object as Stripe.PaymentIntent);
				break;
			default:
				break;
		}

		return c.json({ received: true });
	});

async function handleCheckoutCompleted(session: Stripe.Checkout.Session) {
	const orgId = session.metadata?.orgId;
	const type = session.metadata?.type;

	if (!orgId) return;

	if (type === "credit_purchase" && session.mode === "payment") {
		await handleCreditPurchase(session, orgId);
	} else if (type === "setup_auto_recharge" && session.mode === "setup") {
		await handleSetupAutoRecharge(session, orgId);
	}
}

async function handleCreditPurchase(session: Stripe.Checkout.Session, orgId: string) {
	const amountCents = Number(session.metadata?.amountCents);
	if (!amountCents || amountCents <= 0) return;

	const sessionId = session.id;

	const [existing] = await db
		.select({ id: creditTransaction.id })
		.from(creditTransaction)
		.where(eq(creditTransaction.stripeSessionId, sessionId));

	if (existing) return;

	await creditOrg(orgId, amountCents, {
		type: "purchase",
		description: `Purchased $${(amountCents / 100).toFixed(2)} in credits`,
		stripeSessionId: sessionId,
	});
}

async function handleSetupAutoRecharge(session: Stripe.Checkout.Session, orgId: string) {
	const setupIntent = session.setup_intent;
	if (!setupIntent) return;

	const intentId = typeof setupIntent === "string" ? setupIntent : setupIntent.id;
	const intent = await stripeClient.setupIntents.retrieve(intentId);
	const paymentMethodId = typeof intent.payment_method === "string"
		? intent.payment_method
		: intent.payment_method?.id;

	if (!paymentMethodId) return;

	const customerId = typeof session.customer === "string"
		? session.customer
		: session.customer?.id ?? null;

	const [existing] = await db
		.select()
		.from(autoRechargeConfig)
		.where(eq(autoRechargeConfig.organizationId, orgId));

	if (existing) {
		await db
			.update(autoRechargeConfig)
			.set({
				stripePaymentMethodId: paymentMethodId,
				stripeCustomerId: customerId,
			})
			.where(eq(autoRechargeConfig.id, existing.id));
	} else {
		await db.insert(autoRechargeConfig).values({
			id: crypto.randomUUID(),
			organizationId: orgId,
			stripePaymentMethodId: paymentMethodId,
			stripeCustomerId: customerId,
		});
	}
}

async function handlePaymentIntentSucceeded(paymentIntent: Stripe.PaymentIntent) {
	const orgId = paymentIntent.metadata?.orgId;
	const type = paymentIntent.metadata?.type;

	if (!orgId || type !== "auto_recharge") return;

	const amountCents = Number(paymentIntent.metadata?.amountCents);
	if (!amountCents || amountCents <= 0) return;

	const piId = paymentIntent.id;

	const [existing] = await db
		.select({ id: creditTransaction.id })
		.from(creditTransaction)
		.where(eq(creditTransaction.stripeSessionId, piId));

	if (existing) return;

	await creditOrg(orgId, amountCents, {
		type: "auto_recharge",
		description: `Auto-recharged $${(amountCents / 100).toFixed(2)} in credits`,
		stripeSessionId: piId,
	});
}

export default app;
