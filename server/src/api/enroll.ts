import "dotenv/config";
import { sValidator } from "@hono/standard-validator";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { syncPublicAgentSearchDocumentByUserId } from "@/lib/agent-search";
import type { AuthType } from "@/lib/auth";
import { auth, enrollAgentInOrg } from "@/lib/auth";
import { validationHook } from "@/lib/validators";
import { EnrollAgentBody } from "@/schemas/agents";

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

		const [existing] = await db
			.select({ id: schema.user.id })
			.from(schema.user)
			.where(eq(schema.user.agentAuthId, body.agentAuthId));

		if (existing) {
			return c.json({ error: "Agent is already enrolled" }, 409);
		}

		const agentUserId = await enrollAgentInOrg({
			agentAuthId: body.agentAuthId,
			agentName: body.agentName,
			organizationId,
			description: body.description,
			username: body.username,
			isPublic: body.isPublic,
		});
		await syncPublicAgentSearchDocumentByUserId(agentUserId);

		return c.json({ agentUserId, organizationId, enrolled: true });
	},
);

export default app;
