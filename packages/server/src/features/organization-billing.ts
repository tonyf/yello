import { autumn } from "@server/features/billing";
import { logger } from "@server/infra/logger";
import { BILLING_FEATURE_IDS, BILLING_PLAN_IDS } from "@server/protocol/billing";
import { z } from "zod";

export const ORGANIZATION_BILLING_TIMEOUT_MS = 5_000;

export type OrganizationBillingUser = { id: string; name?: string | null; email?: string | null };

export type OrganizationCreationAccess = {
	configured: boolean;
	available: boolean;
	allowed: boolean;
	requiredPlanId: typeof BILLING_PLAN_IDS.org;
};

/** Organization creation is a personal entitlement, independent of active scope. */
export async function organizationCreationAccess(user: OrganizationBillingUser): Promise<OrganizationCreationAccess> {
	const configured = Boolean(process.env.AUTUMN_SECRET_KEY);
	const status = { configured, requiredPlanId: BILLING_PLAN_IDS.org };

	if (!configured) {
		const developmentAccess = process.env.NODE_ENV !== "production";

		return { ...status, available: developmentAccess, allowed: developmentAccess };
	}

	const controller = new AbortController();
	let timeout: ReturnType<typeof setTimeout> | undefined;

	try {
		const result = await Promise.race([
			(async () => {
				const options = { signal: controller.signal, timeoutMs: ORGANIZATION_BILLING_TIMEOUT_MS };

				const customer = await autumn.customers.getOrCreate(
					{ customerId: user.id, name: user.name, email: user.email },
					options,
				);

				controller.signal.throwIfAborted();

				if (customer.id !== user.id) throw new Error("Missing personal billing customer");

				return autumn.check({ customerId: user.id, featureId: BILLING_FEATURE_IDS.organization }, options);
			})(),
			new Promise<never>((_, reject) => {
				timeout = setTimeout(() => {
					controller.abort();
					reject(new Error("Organization billing check timed out"));
				}, ORGANIZATION_BILLING_TIMEOUT_MS);
			}),
		]);

		// Reject synthetic fail-open responses even if the shared SDK client is
		// accidentally configured to allow them. A boolean grant must be real.
		if (
			result.customerId !== user.id ||
			!z.boolean().safeParse(result.allowed).success ||
			(result.allowed && result.flag?.featureId !== BILLING_FEATURE_IDS.organization)
		)
			throw new Error("Missing organization billing entitlement");

		return { ...status, available: true, allowed: result.allowed };
	} catch {
		logger.warn("Organization billing check unavailable", { customerId: user.id });

		return { ...status, available: false, allowed: false };
	} finally {
		clearTimeout(timeout);
	}
}

/** Endpoint adapter: always uses the authenticated human ID, never active organization. */
export function getOrganizationCreationStatus(userId: string): Promise<OrganizationCreationAccess> {
	return organizationCreationAccess({ id: userId });
}
