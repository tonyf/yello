import "dotenv/config";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { isHandleRegistryConflict } from "@server/features/agents/username";
import type { AuthType } from "@server/features/auth/auth";
import { auth, enrollAgentInOrg } from "@server/features/auth/auth";
import { hasOrganizationPlan, lockAndCheckAgentCreationQuota } from "@server/features/billing";
import { validationHook } from "@server/infra/validators";
import { openApiErrorResponses, openApiJsonResponse } from "@server/schemas/common";
import { EnrollAgentBody, EnrollAgentResponse } from "@server/schemas/users";
import { APIError } from "better-auth";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, validator as sValidator } from "hono-openapi";

/**
 * POST /enroll — Agent-facing endpoint.
 * The agent presents an org-scoped enrollment API key via x-api-key header.
 * We verify the key, extract the org, and create a shadow user + member.
 */
const app = new Hono<{ Variables: AuthType }>().post(
	"/",
	describeRoute({
		description: "Enroll an external agent into an organization using an organization-scoped enrollment key.",
		security: [{ enrollmentApiKey: [] }],
		responses: {
			"200": openApiJsonResponse("Agent enrolled", EnrollAgentResponse),
			...openApiErrorResponses([400, 401, 402, 409]),
		},
	}),
	sValidator("json", EnrollAgentBody, validationHook),
	async (c) => {
		const apiKeyValue = c.req.header("x-api-key");
		if (!apiKeyValue) {
			return c.json({ error: "x-api-key header is required" }, 401);
		}

		const verification = await auth.api.verifyApiKey({
			body: { key: apiKeyValue, configId: "agent-enrollment" },
		});

		if (!verification.valid || !verification.key) {
			return c.json(
				{
					error: verification.error?.message ?? "Invalid enrollment key",
				},
				401,
			);
		}

		const organizationId = verification.key.referenceId;
		const body = c.req.valid("json");
		if (!(await hasOrganizationPlan(organizationId))) {
			return c.json({ error: "This organization needs the Org plan" }, 402);
		}
		const [existing] = await db
			.select({ id: schema.user.id })
			.from(schema.user)
			.where(eq(schema.user.agentAuthId, body.agentAuthId));

		if (existing) {
			return c.json({ error: "Agent is already enrolled" }, 409);
		}

		let creation: { allowed: false } | { allowed: true; agentUserId: string };
		try {
			creation = await db.transaction(async (tx) => {
				if (!(await lockAndCheckAgentCreationQuota({ type: "organization", organizationId }, tx))) {
					return { allowed: false } as const;
				}
				const newAgentUserId = await enrollAgentInOrg(
					{
						agentAuthId: body.agentAuthId,
						agentName: body.agentName,
						organizationId,
						description: body.description,
						username: body.username,
						isPublic: body.isPublic,
					},
					tx,
				);
				return { allowed: true, agentUserId: newAgentUserId } as const;
			});
		} catch (error) {
			if (isHandleRegistryConflict(error)) {
				return c.json({ error: "Username is already taken" }, 409);
			}
			if (error instanceof APIError) {
				return c.json({ error: error.body?.message ?? error.message }, error.statusCode as 400);
			}
			throw error;
		}
		if (!creation.allowed) {
			return c.json({ error: "Agent limit reached for your plan. Upgrade to add more agents." }, 402);
		}

		return c.json({ agentUserId: creation.agentUserId, organizationId, enrolled: true });
	},
);

export default app;
