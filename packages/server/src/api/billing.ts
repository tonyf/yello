import { db } from "@server/db";
import { type AuthenticatedAuthType, requireAuth, requireHuman } from "@server/features/auth";
import { getPersistentAgentBillingStatus } from "@server/features/billing";
import { getOrganizationCreationStatus } from "@server/features/organization-billing";
import { countOrganizationMembers } from "@server/features/organization-seats";
import { BillingStatusResponse, OrganizationCreationStatusResponse } from "@server/schemas/billing";
import { Hono } from "hono";
import { describeRoute, resolver } from "hono-openapi";

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth, requireHuman)
	.get(
		"/status",
		describeRoute({
			description: "Read billing for the current human session scope.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Billing status",
					content: { "application/json": { schema: resolver(BillingStatusResponse) } },
				},
			},
		}),
		async (c) => {
			const userId = c.get("user").id;
			const organizationId = c.get("activeOrganizationId");

			if (organizationId) {
				const member = await db.query.member.findFirst({
					where: { userId: { eq: userId }, organizationId: { eq: organizationId } },
					columns: { id: true },
				});

				if (!member) return c.json({ error: "organization_not_found", message: "Organization not found" }, 404);
			}

			const scope = { userId, organizationId };
			const status = await getPersistentAgentBillingStatus(scope);

			return c.json(
				{ ...status, organizationMembers: organizationId ? await countOrganizationMembers(organizationId) : null },
				200,
			);
		},
	)
	.get(
		"/organization-creation",
		describeRoute({
			description:
				"Read the human's personal organization creation entitlement, independent of active organization.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Organization creation status",
					content: { "application/json": { schema: resolver(OrganizationCreationStatusResponse) } },
				},
			},
		}),
		async (c) => c.json(await getOrganizationCreationStatus(c.get("user").id), 200),
	);

export default app;
