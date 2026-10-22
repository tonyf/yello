import { z } from "zod";

export const OrganizationCreationStatusResponse = z.strictObject({
	configured: z.boolean(),
	available: z.boolean(),
	allowed: z.boolean(),
	requiredPlanId: z.literal("org"),
});

export const BillingStatusResponse = z.strictObject({
	configured: z.boolean(),
	available: z.boolean(),
	customerId: z.string(),
	organizationMembers: z.number().int().nonnegative().nullable(),
	persistentAgents: z.strictObject({
		used: z.number().int().nonnegative(),
		limit: z.number().nonnegative().nullable(),
		unlimited: z.boolean(),
	}),
});
