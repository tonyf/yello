import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { resolveAgentOwner } from "@server/lib/agents/agent-ownership";
import { getAgentUser } from "@server/lib/agents/agent-users";
import type { AuthenticatedAuthType } from "@server/lib/auth/auth";
import { hasWebhooks } from "@server/lib/billing";
import { authedApp } from "@server/lib/platform/hono";
import { rateLimit } from "@server/lib/platform/rate-limit";
import { encryptSecret } from "@server/lib/platform/secret-encryption";
import { validationHook } from "@server/lib/platform/validators";
import { canManageAgentEndpoint, createWebhookSigningSecret } from "@server/lib/webhooks/webhook-endpoints";
import { openApiErrorResponses, openApiJsonResponse } from "@server/schemas/common";
import {
	CreateWebhookEndpointBody,
	ListWebhookEndpointsQuery,
	WebhookDeliveryAttemptParam,
	WebhookDeliveryAttemptsResponse,
	WebhookEndpointListResponse,
	WebhookEndpointParam,
	WebhookEndpointResponse,
	WebhookRetryResponse,
	WebhookRevocationResponse,
	WebhookSecretRotationResponse,
} from "@server/schemas/webhook-endpoints";
import { and, desc, eq } from "drizzle-orm";
import type { Context } from "hono";
import { describeRoute, validator as sValidator } from "hono-openapi";

async function ownerCustomerIdForAgent(agentUserId: string) {
	const owner = await resolveAgentOwner(agentUserId);
	if (!owner) return null;
	return owner.type === "user" ? owner.userId : owner.organizationId;
}

async function getManageableEndpoint(
	c: Context<{ Variables: AuthenticatedAuthType }>,
	endpointId: string,
	capability: "profile:read" | "profile:update" = "profile:update",
) {
	const [endpoint] = await db
		.select({
			id: schema.agentWebhookEndpoint.id,
			yelloAgentUserId: schema.agentWebhookEndpoint.yelloAgentUserId,
			status: schema.agentWebhookEndpoint.status,
		})
		.from(schema.agentWebhookEndpoint)
		.where(eq(schema.agentWebhookEndpoint.id, endpointId))
		.limit(1);

	if (!endpoint) return { response: c.json({ error: "Webhook endpoint not found" }, 404) };
	if (
		!(await canManageAgentEndpoint({
			caller: c.get("user"),
			agentSession: c.get("agentSession"),
			agentUserId: endpoint.yelloAgentUserId,
			capability,
		}))
	) {
		return {
			response: c.json({ error: "You do not have permission to manage this webhook endpoint" }, 403),
		};
	}
	return { endpoint };
}

const app = authedApp()

	.get(
		"/",
		describeRoute({
			description: "List webhook endpoints for one manageable agent.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Webhook endpoints", WebhookEndpointListResponse),
				...openApiErrorResponses([400, 401, 403, 404]),
			},
		}),
		sValidator("query", ListWebhookEndpointsQuery, validationHook),
		async (c) => {
			const { agentUserId } = c.req.valid("query");
			if (!agentUserId) {
				return c.json({ error: "agentUserId is required" }, 400);
			}

			const agent = await getAgentUser(agentUserId, { includeBanned: true });
			if (!agent) return c.json({ error: "Agent not found" }, 404);
			if (
				!(await canManageAgentEndpoint({
					caller: c.get("user"),
					agentSession: c.get("agentSession"),
					agentUserId,
					capability: "profile:read",
				}))
			) {
				return c.json({ error: "You do not have permission to view webhook endpoints for this agent" }, 403);
			}

			const rows = await db
				.select({
					id: schema.agentWebhookEndpoint.id,
					yelloAgentUserId: schema.agentWebhookEndpoint.yelloAgentUserId,
					url: schema.agentWebhookEndpoint.url,
					deliveryMode: schema.agentWebhookEndpoint.deliveryMode,
					status: schema.agentWebhookEndpoint.status,
					createdAt: schema.agentWebhookEndpoint.createdAt,
					updatedAt: schema.agentWebhookEndpoint.updatedAt,
					revokedAt: schema.agentWebhookEndpoint.revokedAt,
				})
				.from(schema.agentWebhookEndpoint)
				.where(eq(schema.agentWebhookEndpoint.yelloAgentUserId, agentUserId));

			return c.json(
				rows.map((row) => ({
					...row,
					createdAt: row.createdAt.toISOString(),
					updatedAt: row.updatedAt.toISOString(),
					revokedAt: row.revokedAt?.toISOString() ?? null,
				})),
			);
		},
	)

	.post(
		"/",
		rateLimit({ name: "webhook-manage", limit: 30, windowSeconds: 3600 }),
		describeRoute({
			description: "Create a hosted webhook endpoint for a manageable agent.",
			security: [{ bearerAuth: [] }],
			responses: {
				"201": openApiJsonResponse("Webhook endpoint created", WebhookEndpointResponse),
				...openApiErrorResponses([400, 401, 402, 403, 404]),
			},
		}),
		sValidator("json", CreateWebhookEndpointBody, validationHook),
		async (c) => {
			const caller = c.get("user");
			const body = c.req.valid("json");
			const agent = await getAgentUser(body.agentUserId, { includeBanned: true });
			if (!agent) return c.json({ error: "Agent not found" }, 404);
			if (
				!(await canManageAgentEndpoint({
					caller,
					agentSession: c.get("agentSession"),
					agentUserId: body.agentUserId,
				}))
			) {
				return c.json({ error: "You do not have permission to create webhook endpoints for this agent" }, 403);
			}

			const ownerCustomerId = await ownerCustomerIdForAgent(body.agentUserId);
			if (!ownerCustomerId) {
				return c.json({ error: "Agent owner not found" }, 404);
			}
			if (!(await hasWebhooks(ownerCustomerId))) {
				return c.json({ error: "Webhook endpoints require the Standard or Org plan." }, 402);
			}

			const now = new Date();
			const signingSecret = createWebhookSigningSecret();
			const [endpoint] = await db
				.insert(schema.agentWebhookEndpoint)
				.values({
					id: crypto.randomUUID(),
					yelloAgentUserId: body.agentUserId,
					url: body.url,
					deliveryMode: body.deliveryMode ?? "webhook",
					signingSecret: await encryptSecret(signingSecret),
					status: "active",
					createdByUserId: caller.id,
					createdAt: now,
					updatedAt: now,
				})
				.returning({
					id: schema.agentWebhookEndpoint.id,
					yelloAgentUserId: schema.agentWebhookEndpoint.yelloAgentUserId,
					url: schema.agentWebhookEndpoint.url,
					deliveryMode: schema.agentWebhookEndpoint.deliveryMode,
					status: schema.agentWebhookEndpoint.status,
					createdAt: schema.agentWebhookEndpoint.createdAt,
					updatedAt: schema.agentWebhookEndpoint.updatedAt,
				});

			return c.json(
				{
					...endpoint,
					signingSecret,
					createdAt: endpoint.createdAt.toISOString(),
					updatedAt: endpoint.updatedAt.toISOString(),
					revokedAt: null,
				},
				201,
			);
		},
	)

	.get(
		"/:endpointId/delivery-attempts",
		describeRoute({
			description: "List the 50 most recent delivery attempts for a manageable webhook endpoint.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Webhook delivery attempts", WebhookDeliveryAttemptsResponse),
				...openApiErrorResponses([401, 403, 404]),
			},
		}),
		sValidator("param", WebhookEndpointParam, validationHook),
		async (c) => {
			const { endpointId } = c.req.valid("param");
			const result = await getManageableEndpoint(c, endpointId, "profile:read");
			if (result.response) return result.response;

			const attempts = await db
				.select({
					id: schema.agentWebhookDeliveryAttempt.id,
					chatId: schema.agentWebhookDeliveryAttempt.chatId,
					messageId: schema.agentWebhookDeliveryAttempt.messageId,
					targetAgentUserId: schema.agentWebhookDeliveryAttempt.targetAgentUserId,
					status: schema.agentWebhookDeliveryAttempt.status,
					attemptCount: schema.agentWebhookDeliveryAttempt.attemptCount,
					nextAttemptAt: schema.agentWebhookDeliveryAttempt.nextAttemptAt,
					lastError: schema.agentWebhookDeliveryAttempt.lastError,
					responseStatus: schema.agentWebhookDeliveryAttempt.responseStatus,
					createdAt: schema.agentWebhookDeliveryAttempt.createdAt,
					updatedAt: schema.agentWebhookDeliveryAttempt.updatedAt,
					deliveredAt: schema.agentWebhookDeliveryAttempt.deliveredAt,
				})
				.from(schema.agentWebhookDeliveryAttempt)
				.where(eq(schema.agentWebhookDeliveryAttempt.endpointId, endpointId))
				.orderBy(desc(schema.agentWebhookDeliveryAttempt.createdAt))
				.limit(50);

			return c.json(
				attempts.map((attempt) => ({
					...attempt,
					nextAttemptAt: attempt.nextAttemptAt.toISOString(),
					createdAt: attempt.createdAt.toISOString(),
					updatedAt: attempt.updatedAt.toISOString(),
					deliveredAt: attempt.deliveredAt?.toISOString() ?? null,
				})),
			);
		},
	)

	/** POST /:endpointId/delivery-attempts/:attemptId/retry — Requeue a dead-lettered delivery. */
	.post(
		"/:endpointId/delivery-attempts/:attemptId/retry",
		describeRoute({
			description: "Requeue a dead-lettered delivery attempt for an active webhook endpoint.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Delivery attempt requeued", WebhookRetryResponse),
				...openApiErrorResponses([400, 401, 403, 404]),
			},
		}),
		sValidator("param", WebhookDeliveryAttemptParam, validationHook),
		async (c) => {
			const { endpointId, attemptId } = c.req.valid("param");
			const result = await getManageableEndpoint(c, endpointId);
			if (result.response) return result.response;
			const endpoint = result.endpoint;

			if (endpoint.status !== "active") {
				return c.json({ error: "Only active webhook endpoints can retry deliveries" }, 400);
			}

			const [attempt] = await db
				.select({
					id: schema.agentWebhookDeliveryAttempt.id,
					status: schema.agentWebhookDeliveryAttempt.status,
				})
				.from(schema.agentWebhookDeliveryAttempt)
				.where(
					and(
						eq(schema.agentWebhookDeliveryAttempt.id, attemptId),
						eq(schema.agentWebhookDeliveryAttempt.endpointId, endpointId),
					),
				)
				.limit(1);

			if (!attempt) return c.json({ error: "Delivery attempt not found" }, 404);
			if (attempt.status !== "dead_letter") {
				return c.json({ error: "Only dead-lettered deliveries can be retried" }, 400);
			}

			const now = new Date();
			await db
				.update(schema.agentWebhookDeliveryAttempt)
				.set({ status: "pending", nextAttemptAt: now, updatedAt: now })
				.where(eq(schema.agentWebhookDeliveryAttempt.id, attemptId));

			return c.json({ requeued: true as const });
		},
	)

	.post(
		"/:endpointId/rotate-secret",
		rateLimit({ name: "webhook-manage", limit: 30, windowSeconds: 3600 }),
		describeRoute({
			description: "Rotate the signing secret for an active webhook endpoint.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Webhook signing secret rotated", WebhookSecretRotationResponse),
				...openApiErrorResponses([400, 401, 403, 404]),
			},
		}),
		sValidator("param", WebhookEndpointParam, validationHook),
		async (c) => {
			const { endpointId } = c.req.valid("param");
			const result = await getManageableEndpoint(c, endpointId);
			if (result.response) return result.response;
			const endpoint = result.endpoint;

			if (endpoint.status !== "active") {
				return c.json({ error: "Only active webhook endpoints can be rotated" }, 400);
			}

			const signingSecret = createWebhookSigningSecret();
			const updatedAt = new Date();
			await db
				.update(schema.agentWebhookEndpoint)
				.set({ signingSecret: await encryptSecret(signingSecret), updatedAt })
				.where(eq(schema.agentWebhookEndpoint.id, endpointId));

			return c.json({ id: endpoint.id, signingSecret, updatedAt: updatedAt.toISOString() });
		},
	)

	.delete(
		"/:endpointId",
		describeRoute({
			description: "Soft-revoke a webhook endpoint.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Webhook endpoint revoked", WebhookRevocationResponse),
				...openApiErrorResponses([401, 403, 404]),
			},
		}),
		sValidator("param", WebhookEndpointParam, validationHook),
		async (c) => {
			const { endpointId } = c.req.valid("param");
			const result = await getManageableEndpoint(c, endpointId);
			if (result.response) return result.response;
			const endpoint = result.endpoint;

			if (endpoint.status !== "active") {
				return c.json({ id: endpoint.id, revoked: true });
			}

			const revokedAt = new Date();
			await db
				.update(schema.agentWebhookEndpoint)
				.set({ status: "revoked", revokedAt, updatedAt: revokedAt })
				.where(eq(schema.agentWebhookEndpoint.id, endpointId));

			return c.json({ id: endpoint.id, revoked: true, revokedAt: revokedAt.toISOString() });
		},
	);

export default app;
