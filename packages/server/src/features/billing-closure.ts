import { type DbTransaction, db } from "@server/db";
import * as s from "@server/db/schema";
import { autumn, billingConfigured } from "@server/features/billing";
import { BILLING_PLAN_IDS } from "@server/protocol/billing";
import { APIError } from "better-auth/api";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";

export async function lockBillingScope(tx: DbTransaction, customerId: string) {
	await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`billing-closure:${customerId}`}, 0))`);
}

export async function requireOpenBillingScope(tx: DbTransaction, customerId: string) {
	await lockBillingScope(tx, customerId);

	const [closing] = await tx
		.select()
		.from(s.billingClosure)
		.where(eq(s.billingClosure.customerId, customerId))
		.limit(1);

	if (closing)
		throw new APIError("CONFLICT", {
			message:
				"Account closure is pending. Retry closure or contact support@yello.sh before making another purchase.",
		});
}

/** Run in Better Auth's beforeDelete hook: its internal deletion removes login
 * credentials before the user row, so a database adapter hook would be too late
 * to keep the account usable when the payment provider is unavailable.
 */
export async function closeBillingScope(customerId: string, scopeType: "user" | "organization") {
	if (!billingConfigured()) {
		if (process.env.NODE_ENV === "production") throw closureUnavailable();

		return;
	}

	await db.transaction(async (tx) => {
		await lockBillingScope(tx, customerId);
		await tx.insert(s.billingClosure).values({ customerId, scopeType }).onConflictDoNothing();
	});

	try {
		const customer = await getCustomer(customerId);

		if (customer) {
			for (const subscription of customer.subscriptions) {
				if (subscription.planId === BILLING_PLAN_IDS.free || subscription.canceledAt !== null) continue;
				await autumn.billing.update({
					customerId,
					subscriptionId: subscription.id,
					cancelAction: "cancel_end_of_cycle",
				});
			}

			const verified = await getCustomer(customerId);

			if (
				verified?.subscriptions.some(
					(subscription) =>
						subscription.planId !== BILLING_PLAN_IDS.free &&
						(subscription.canceledAt === null || subscription.expiresAt === null),
				)
			)
				throw closureUnavailable();
		}

		await db
			.update(s.billingClosure)
			.set({ cancellationVerifiedAt: new Date() })
			.where(eq(s.billingClosure.customerId, customerId));
	} catch {
		// Never delete login access based on an uncertain provider response.
		throw closureUnavailable();
	}
}

async function getCustomer(customerId: string) {
	try {
		const customer = await autumn.customers.get({ customerId });

		if (customer.id !== customerId) throw closureUnavailable();

		return customer;
	} catch (error) {
		const failure = z.object({ statusCode: z.literal(404), body: z.string() }).safeParse(error);

		if (failure.success) {
			const body = z.object({ code: z.literal("customer_not_found") }).safeParse(JSON.parse(failure.data.body));

			if (body.success) return null;
		}

		throw error;
	}
}

export async function prepareUserBillingClosure(userId: string) {
	await db.transaction(async (tx) => {
		const memberships = await tx.select().from(s.member).where(eq(s.member.userId, userId));

		const owned = memberships
			.filter((membership) => membership.role.split(",").includes("owner"))
			.sort((a, b) => a.organizationId.localeCompare(b.organizationId));

		for (const membership of owned) {
			// Concurrent owners must not each rely on the other pending closure.
			await tx.execute(
				sql`select pg_advisory_xact_lock(hashtextextended(${`organization-owner-closure:${membership.organizationId}`}, 0))`,
			);

			const [otherOwner] = await tx
				.select({ id: s.member.id })
				.from(s.member)
				.leftJoin(s.billingClosure, eq(s.billingClosure.customerId, s.member.userId))
				.where(
					and(
						eq(s.member.organizationId, membership.organizationId),
						ne(s.member.userId, userId),
						isNull(s.billingClosure.customerId),
						sql`'owner' = ANY(string_to_array(${s.member.role}, ','))`,
					),
				)
				.limit(1);

			if (!otherOwner)
				throw new APIError("CONFLICT", {
					message:
						"Transfer ownership or close each organization where you are the last owner before deleting your personal account.",
				});
		}

		await lockBillingScope(tx, userId);
		await tx.insert(s.billingClosure).values({ customerId: userId, scopeType: "user" }).onConflictDoNothing();
	});
	await closeBillingScope(userId, "user");
}

function closureUnavailable() {
	return new APIError("SERVICE_UNAVAILABLE", {
		message:
			"We could not verify subscription cancellation. Your account remains open. Retry deletion or contact support@yello.sh.",
	});
}
