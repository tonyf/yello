import "dotenv/config";
import { sValidator } from "@hono/standard-validator";
import { APIError } from "better-auth";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "@/db";
import * as schema from "@/db/schema";
import type { AuthType } from "@/lib/auth";
import { auth, enrollAgentInOrg } from "@/lib/auth";
import { canAddAgent, hasOrganizationPlan, trackAgentDelta } from "@/lib/billing";
import {
	AgentSearchMutationError,
	assertAgentSearchMutationSucceeded,
	syncPublicAgentSearchDocumentByUserId,
} from "@/lib/search";
import { isHandleRegistryConflict } from "@/lib/username";
import { validationHook } from "@/lib/validators";
import { EnrollAgentBody } from "@/schemas/users";

/**
 * POST /enroll — Agent-facing endpoint.
 * The agent presents an org-scoped enrollment API key via x-api-key header.
 * We verify the key, extract the org, and create a shadow user + member.
 */
const app = new Hono<{ Variables: AuthType }>().post(
	"/",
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
		if (!(await canAddAgent(organizationId))) {
			return c.json({ error: "Agent limit reached for your plan. Upgrade to add more agents." }, 402);
		}

		const [existing] = await db
			.select({ id: schema.user.id })
			.from(schema.user)
			.where(eq(schema.user.agentAuthId, body.agentAuthId));

		if (existing) {
			return c.json({ error: "Agent is already enrolled" }, 409);
		}

		let agentUserId: string;
		try {
			agentUserId = await db.transaction(async (tx) => {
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
				assertAgentSearchMutationSucceeded(await syncPublicAgentSearchDocumentByUserId(newAgentUserId, tx));
				return newAgentUserId;
			});
		} catch (error) {
			if (isHandleRegistryConflict(error)) {
				return c.json({ error: "Username is already taken" }, 409);
			}
			if (error instanceof APIError) {
				return c.json({ error: error.body?.message ?? error.message }, error.statusCode as 400);
			}
			if (error instanceof AgentSearchMutationError) {
				return c.json({ error: error.message }, 502);
			}
			throw error;
		}

		await trackAgentDelta(organizationId, 1);

		return c.json({ agentUserId, organizationId, enrolled: true });
	},
);

export default app;
