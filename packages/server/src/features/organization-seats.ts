import { type DbTransaction, db } from "@server/db";
import { member } from "@server/db/schema";
import { autumn, billingConfigured } from "@server/features/billing";
import { BILLING_FEATURE_IDS, BILLING_PLANS } from "@server/protocol/billing";
import { APIError } from "better-auth/api";
import { count, eq, sql } from "drizzle-orm";
import { z } from "zod";

export async function lockOrganizationSeats(tx: DbTransaction, organizationId: string) {
	await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`organization-seats:${organizationId}`}, 0))`);
}

export async function countOrganizationMembers(organizationId: string, reader: DbTransaction | typeof db = db) {
	const [result] = await reader
		.select({ value: count() })
		.from(member)
		.where(eq(member.organizationId, organizationId));

	return result?.value ?? 0;
}

/** Count committed memberships, not the provider's eventually synchronized usage. */
export async function requireOrganizationSeat(tx: DbTransaction, organizationId: string, role: string | undefined) {
	await lockOrganizationSeats(tx, organizationId);
	const used = await countOrganizationMembers(organizationId, tx);

	// A new organization needs its first owner before that owner can purchase its plan.
	if (used === 0 && role === "owner") return;

	if (!billingConfigured() && process.env.NODE_ENV !== "production") return;
	let granted: number;

	try {
		if (!billingConfigured()) throw new Error("Billing is not configured");

		const result = await autumn.check({
			customerId: organizationId,
			featureId: BILLING_FEATURE_IDS.seats,
			requiredBalance: 0,
		});

		if (result.customerId !== organizationId || !z.boolean().safeParse(result.allowed).success)
			throw new Error("Invalid seat entitlement");

		if (!result.balance && !result.allowed) granted = 0;
		else {
			const balance = result.balance;

			if (
				!balance ||
				balance.featureId !== BILLING_FEATURE_IDS.seats ||
				balance.unlimited !== false ||
				!Number.isSafeInteger(balance.granted) ||
				balance.granted < 0
			)
				throw new Error("Invalid seat balance");
			granted = result.allowed ? balance.granted : 0;
		}
	} catch {
		throw new APIError("SERVICE_UNAVAILABLE", {
			code: "BILLING_UNAVAILABLE",
			message: "Billing is temporarily unavailable. Try adding the member again later.",
		});
	}

	if (used >= granted)
		throw new APIError("FORBIDDEN", {
			code: "ORGANIZATION_SEAT_LIMIT_REACHED",
			message: "All purchased seats are in use. Ask an owner or admin to add seats in organization billing.",
		});
}

export async function requireSeatPurchase(tx: DbTransaction, organizationId: string, seats: number) {
	await lockOrganizationSeats(tx, organizationId);
	const minimum = Math.max(BILLING_PLANS.org.minimumSeats, await countOrganizationMembers(organizationId, tx));

	if (!Number.isSafeInteger(seats) || seats < minimum)
		throw new APIError("BAD_REQUEST", {
			code: "SEATS_BELOW_MEMBER_COUNT",
			message: `This organization requires at least ${minimum} seats. Remove members before reducing seats.`,
		});
}
