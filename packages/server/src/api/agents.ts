import { db } from "@server/db";
import * as schema from "@server/db/schema";
import {
	activateEphemeralAgentRuntime,
	bindPersistentAgentRuntime,
	denyEphemeralAgentRuntime,
	getPendingAgentApproval,
} from "@server/features/agents/agent-runtime-binding";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgent, requireAuth, requireHuman } from "@server/features/auth";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import {
	AgentLifecycleResponse,
	EphemeralAgentCreateBody,
	EphemeralAgentDenyBody,
	EphemeralAgentDenyResponse,
	PendingAgentApprovalParams,
	PendingAgentApprovalQuery,
	PendingAgentApprovalResponse,
	PersistentAgentBindBody,
	PersistentAgentCreateBody,
	PersistentAgentParams,
} from "@server/schemas/agents";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	.post(
		"/",
		requireHuman,
		describeRoute({
			description: "Pre-register a persistent agent before a runtime connects.",
			security: [{ bearerAuth: [] }],
			responses: {
				201: {
					description: "Created",
					content: { "application/json": { schema: resolver(AgentLifecycleResponse) } },
				},
			},
		}),
		validator("json", PersistentAgentCreateBody),
		async (c) => {
			const user = c.get("user");
			const body = c.req.valid("json");
			const now = new Date();

			try {
				const [created] = await db
					.insert(schema.agentProfile)
					.values({
						name: body.name,
						username: body.username,
						description: body.description || null,
						image: null,
						isPublic: body.isPublic,
						kind: "persistent",
						userId: user.id,
						organizationId: c.get("activeOrganizationId"),
						agentAuthId: null,
						createdAt: now,
						updatedAt: now,
					})
					.returning();
				if (!created) throw new Error("Unable to create persistent agent");

				return c.json(created, 201);
			} catch (error) {
				if (!isUniqueViolation(error)) throw error;
				return c.json({ error: "username_taken", message: "Username is already taken" }, 409);
			}
		},
	)

	.post(
		"/ephemeral",
		requireHuman,
		describeRoute({
			description: "Approve a device registration and create its ephemeral agent profile.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Existing profile",
					content: { "application/json": { schema: resolver(AgentLifecycleResponse) } },
				},
				201: {
					description: "Created",
					content: { "application/json": { schema: resolver(AgentLifecycleResponse) } },
				},
			},
		}),
		validator("json", EphemeralAgentCreateBody),
		async (c) => {
			const user = c.get("user");
			const body = c.req.valid("json");
			const result = await activateEphemeralAgentRuntime({
				headers: c.req.raw.headers,
				agentId: body.agentId,
				userCode: body.userCode,
				userId: user.id,
				organizationId: c.get("activeOrganizationId"),
				username: body.username,
				isPublic: body.isPublic,
			});

			if (!result.ok) return result.response;
			return c.json(result.profile, result.created ? 201 : 200);
		},
	)

	.post(
		"/ephemeral/deny",
		requireHuman,
		describeRoute({
			description: "Deny a code-verified Agent Auth device registration.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Denied",
					content: { "application/json": { schema: resolver(EphemeralAgentDenyResponse) } },
				},
			},
		}),
		validator("json", EphemeralAgentDenyBody),
		async (c) => {
			const body = c.req.valid("json");
			const result = await denyEphemeralAgentRuntime({
				headers: c.req.raw.headers,
				agentId: body.agentId,
				userCode: body.userCode,
			});

			if (!result.ok) return result.response;
			return c.json({ agentId: result.agentId, status: "denied" as const }, 200);
		},
	)

	.get(
		"/:agentId/pending-approval",
		requireHuman,
		describeRoute({
			description: "Preview a pending Agent Auth device request after verifying its user code.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Pending runtime approval",
					content: { "application/json": { schema: resolver(PendingAgentApprovalResponse) } },
				},
			},
		}),
		validator("param", PendingAgentApprovalParams),
		validator("query", PendingAgentApprovalQuery),
		async (c) => {
			const { agentId } = c.req.valid("param");
			const { code } = c.req.valid("query");
			const approval = await getPendingAgentApproval({ agentId, userCode: code });
			if (!approval) {
				return c.json({ error: "approval_not_found", message: "Runtime request not found or expired" }, 404);
			}
			return c.json(approval, 200);
		},
	)

	.get(
		"/self",
		requireAgent,
		describeRoute({
			description: "Resolve the authenticated runtime to its Yello agent profile.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Current agent",
					content: { "application/json": { schema: resolver(AgentLifecycleResponse) } },
				},
			},
		}),
		(c) => c.json(c.get("agent"), 200),
	)

	.post(
		"/:agentId/bind",
		requireHuman,
		describeRoute({
			description: "Bind or replace a persistent agent runtime through a device approval.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Bound",
					content: { "application/json": { schema: resolver(AgentLifecycleResponse) } },
				},
			},
		}),
		validator("param", PersistentAgentParams),
		validator("json", PersistentAgentBindBody),
		async (c) => {
			const user = c.get("user");
			const { agentId } = c.req.valid("param");
			const body = c.req.valid("json");
			const result = await bindPersistentAgentRuntime({
				targetAgentId: agentId,
				approvalId: body.deviceCode,
				userCode: body.userCode,
				capabilities: body.capabilities,
				userId: user.id,
				headers: c.req.raw.headers,
			});

			if (!result.ok) return result.response;
			return c.json(result.profile, 200);
		},
	);

export default app;
