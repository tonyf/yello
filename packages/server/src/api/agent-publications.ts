import { AGENT_CAPABILITY } from "@server/features/agents/capabilities";
import { OwnedAgentError } from "@server/features/agents/owned-agent-management";
import {
	decidePublication,
	inspectPublicationApproval,
	publicationStatus,
	startPublication,
} from "@server/features/agents/publication-approval";
import {
	type AuthenticatedAuthType,
	requireAgent,
	requireAgentCapability,
	requireAuth,
	requireHuman,
} from "@server/features/auth";
import { Hono } from "hono";
import { validator } from "hono-openapi";
import { z } from "zod";

const params = z.object({ requestId: z.uuid() });
const code = z.string().regex(/^[A-Fa-f0-9-]{16,19}$/);
const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.onError((error, c) => {
		if (error instanceof OwnedAgentError) return c.json({ error: error.code, message: error.message }, error.status);
		throw error;
	})
	.use("*", requireAuth)
	.post("/", requireAgent, requireAgentCapability(AGENT_CAPABILITY.profileUpdate, false), async (c) =>
		c.json(
			await startPublication({
				profileId: c.get("agent").id,
				runtimeId: c.get("agentSession").agent.id,
				userId: c.get("user").id,
			}),
		),
	)
	.get(
		"/:requestId/status",
		requireAgent,
		requireAgentCapability(AGENT_CAPABILITY.profileRead, false),
		validator("param", params),
		async (c) =>
			c.json(
				await publicationStatus(
					{ profileId: c.get("agent").id, runtimeId: c.get("agentSession").agent.id, userId: c.get("user").id },
					c.req.valid("param").requestId,
				),
			),
	)
	.get(
		"/:requestId/approval",
		requireHuman,
		validator("param", params),
		validator("query", z.object({ code })),
		async (c) =>
			c.json(
				await inspectPublicationApproval(
					c.req.valid("param").requestId,
					c.req.valid("query").code,
					c.get("user").id,
				),
			),
	)
	.post(
		"/:requestId/approval",
		requireHuman,
		validator("param", params),
		validator("json", z.strictObject({ code, action: z.enum(["approve", "deny"]) })),
		async (c) =>
			c.json(
				await decidePublication(
					c.req.valid("param").requestId,
					c.req.valid("json").code,
					c.get("user").id,
					c.req.valid("json").action,
				),
			),
	);
export default app;
