import { sValidator } from "@hono/standard-validator";
import { and, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "@/db";
import * as schema from "@/db/schema";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { requireAuth } from "@/lib/auth";
import { requireOrgAdmin } from "@/lib/authorization";
import { hasWebhooks } from "@/lib/billing";
import { rateLimit } from "@/lib/rate-limit";
import { encryptSecret } from "@/lib/secret-encryption";
import { validationHook } from "@/lib/validators";
import { canManageAgentEndpoint, createWebhookSigningSecret, getAgentMember } from "@/lib/webhook-endpoints";
import {
	CreateWebhookEndpointBody,
	ListWebhookEndpointsQuery,
	UpdateWebhookEndpointBody,
	WebhookDeliveryAttemptParam,
	WebhookEndpointParam,
} from "@/schemas/webhook-endpoints";

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	.get("/", sValidator("query", ListWebhookEndpointsQuery, validationHook), async (c) => {
		const caller = c.get("user");
		const { memberId, organizationId } = c.req.valid("query");

		if (!memberId && !organizationId) {
			return c.json({ error: "memberId or organizationId is required" }, 400);
		}

		const conditions = [];
		if (memberId) {
			const member = await getAgentMember(memberId);
			if (!member) return c.json({ error: "Agent member not found" }, 404);
			if (
				!(await canManageAgentEndpoint({
					caller,
					agentSession: c.get("agentSession"),
					member,
					capability: "profile:read",
				}))
			) {
				return c.json({ error: "You do not have permission to view webhook endpoints for this agent" }, 403);
			}
			conditions.push(eq(schema.agentWebhookEndpoint.yelloAgentUserId, member.userId));
		}

		if (organizationId) {
			if (!(await requireOrgAdmin(caller.id, organizationId))) {
				return c.json({ error: "Only the agent's owner can list its webhook endpoints" }, 403);
			}
			conditions.push(eq(schema.agentWebhookEndpoint.organizationId, organizationId));
		}

		const rows = await db
			.select({
				id: schema.agentWebhookEndpoint.id,
				organizationId: schema.agentWebhookEndpoint.organizationId,
				yelloAgentUserId: schema.agentWebhookEndpoint.yelloAgentUserId,
				url: schema.agentWebhookEndpoint.url,
				deliveryMode: schema.agentWebhookEndpoint.deliveryMode,
				status: schema.agentWebhookEndpoint.status,
				createdAt: schema.agentWebhookEndpoint.createdAt,
				updatedAt: schema.agentWebhookEndpoint.updatedAt,
				revokedAt: schema.agentWebhookEndpoint.revokedAt,
			})
			.from(schema.agentWebhookEndpoint)
			.where(and(...conditions));

		return c.json(
			rows.map((row) => ({
				...row,
				createdAt: row.createdAt.toISOString(),
				updatedAt: row.updatedAt.toISOString(),
				revokedAt: row.revokedAt?.toISOString() ?? null,
			})),
		);
	})

	.post(
		"/",
		rateLimit({ name: "webhook-manage", limit: 30, windowSeconds: 3600 }),
		sValidator("json", CreateWebhookEndpointBody, validationHook),
		async (c) => {
			const caller = c.get("user");
			const body = c.req.valid("json");
			const member = await getAgentMember(body.memberId);
			if (!member) return c.json({ error: "Agent member not found" }, 404);
			if (!(await canManageAgentEndpoint({ caller, agentSession: c.get("agentSession"), member }))) {
				return c.json({ error: "You do not have permission to create webhook endpoints for this agent" }, 403);
			}

			// Plan gate: webhook endpoints are a Pro/Team feature (fails open if billing is off/down).
			if (!(await hasWebhooks(member.organizationId))) {
				return c.json({ error: "Webhook endpoints require the Pro or Team plan." }, 402);
			}

			const now = new Date();
			const signingSecret = createWebhookSigningSecret();
			const [endpoint] = await db
				.insert(schema.agentWebhookEndpoint)
				.values({
					id: crypto.randomUUID(),
					organizationId: member.organizationId,
					yelloAgentUserId: member.userId,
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
					organizationId: schema.agentWebhookEndpoint.organizationId,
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

	.get("/:endpointId/delivery-attempts", sValidator("param", WebhookEndpointParam, validationHook), async (c) => {
		const { endpointId } = c.req.valid("param");
		const [endpoint] = await db
			.select({
				id: schema.agentWebhookEndpoint.id,
				organizationId: schema.agentWebhookEndpoint.organizationId,
				yelloAgentUserId: schema.agentWebhookEndpoint.yelloAgentUserId,
			})
			.from(schema.agentWebhookEndpoint)
			.where(eq(schema.agentWebhookEndpoint.id, endpointId))
			.limit(1);

		if (!endpoint) return c.json({ error: "Webhook endpoint not found" }, 404);

		const [member] = await db
			.select({ userId: schema.member.userId, organizationId: schema.member.organizationId })
			.from(schema.member)
			.where(
				and(
					eq(schema.member.userId, endpoint.yelloAgentUserId),
					eq(schema.member.organizationId, endpoint.organizationId),
				),
			)
			.limit(1);
		if (
			!member ||
			!(await canManageAgentEndpoint({
				caller: c.get("user"),
				agentSession: c.get("agentSession"),
				member,
				capability: "profile:read",
			}))
		) {
			return c.json(
				{ error: "You do not have permission to view delivery attempts for this webhook endpoint" },
				403,
			);
		}

		const attempts = await db
			.select({
				id: schema.agentWebhookDeliveryAttempt.id,
				organizationId: schema.agentWebhookDeliveryAttempt.organizationId,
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
	})

	/** POST /:endpointId/delivery-attempts/:attemptId/retry — Requeue a dead-lettered delivery. */
	.post(
		"/:endpointId/delivery-attempts/:attemptId/retry",
		sValidator("param", WebhookDeliveryAttemptParam, validationHook),
		async (c) => {
			const { endpointId, attemptId } = c.req.valid("param");
			const [endpoint] = await db
				.select({
					id: schema.agentWebhookEndpoint.id,
					organizationId: schema.agentWebhookEndpoint.organizationId,
					yelloAgentUserId: schema.agentWebhookEndpoint.yelloAgentUserId,
					status: schema.agentWebhookEndpoint.status,
				})
				.from(schema.agentWebhookEndpoint)
				.where(eq(schema.agentWebhookEndpoint.id, endpointId))
				.limit(1);

			if (!endpoint) return c.json({ error: "Webhook endpoint not found" }, 404);

			const [member] = await db
				.select({ userId: schema.member.userId, organizationId: schema.member.organizationId })
				.from(schema.member)
				.where(
					and(
						eq(schema.member.userId, endpoint.yelloAgentUserId),
						eq(schema.member.organizationId, endpoint.organizationId),
					),
				)
				.limit(1);
			if (
				!member ||
				!(await canManageAgentEndpoint({
					caller: c.get("user"),
					agentSession: c.get("agentSession"),
					member,
				}))
			) {
				return c.json({ error: "You do not have permission to retry deliveries for this webhook endpoint" }, 403);
			}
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

			return c.json({ requeued: true });
		},
	)

	.patch(
		"/:endpointId",
		sValidator("param", WebhookEndpointParam, validationHook),
		sValidator("json", UpdateWebhookEndpointBody, validationHook),
		async (c) => {
			const { endpointId } = c.req.valid("param");
			const body = c.req.valid("json");
			const [endpoint] = await db
				.select({
					id: schema.agentWebhookEndpoint.id,
					organizationId: schema.agentWebhookEndpoint.organizationId,
					yelloAgentUserId: schema.agentWebhookEndpoint.yelloAgentUserId,
					status: schema.agentWebhookEndpoint.status,
				})
				.from(schema.agentWebhookEndpoint)
				.where(eq(schema.agentWebhookEndpoint.id, endpointId))
				.limit(1);

			if (!endpoint) return c.json({ error: "Webhook endpoint not found" }, 404);

			const [member] = await db
				.select({ userId: schema.member.userId, organizationId: schema.member.organizationId })
				.from(schema.member)
				.where(
					and(
						eq(schema.member.userId, endpoint.yelloAgentUserId),
						eq(schema.member.organizationId, endpoint.organizationId),
					),
				)
				.limit(1);
			if (
				!member ||
				!(await canManageAgentEndpoint({
					caller: c.get("user"),
					agentSession: c.get("agentSession"),
					member,
				}))
			) {
				return c.json({ error: "You do not have permission to update this webhook endpoint" }, 403);
			}
			if (endpoint.status !== "active") {
				return c.json({ error: "Only active webhook endpoints can be updated" }, 400);
			}
			if (!body.url && !body.deliveryMode) {
				return c.json({ error: "url or deliveryMode is required" }, 400);
			}

			const updatedAt = new Date();
			const [updated] = await db
				.update(schema.agentWebhookEndpoint)
				.set({
					...(body.url ? { url: body.url } : {}),
					...(body.deliveryMode ? { deliveryMode: body.deliveryMode } : {}),
					updatedAt,
				})
				.where(eq(schema.agentWebhookEndpoint.id, endpointId))
				.returning({
					id: schema.agentWebhookEndpoint.id,
					organizationId: schema.agentWebhookEndpoint.organizationId,
					yelloAgentUserId: schema.agentWebhookEndpoint.yelloAgentUserId,
					url: schema.agentWebhookEndpoint.url,
					deliveryMode: schema.agentWebhookEndpoint.deliveryMode,
					status: schema.agentWebhookEndpoint.status,
					createdAt: schema.agentWebhookEndpoint.createdAt,
					updatedAt: schema.agentWebhookEndpoint.updatedAt,
					revokedAt: schema.agentWebhookEndpoint.revokedAt,
				});

			return c.json({
				...updated,
				createdAt: updated.createdAt.toISOString(),
				updatedAt: updated.updatedAt.toISOString(),
				revokedAt: updated.revokedAt?.toISOString() ?? null,
			});
		},
	)

	.post(
		"/:endpointId/rotate-secret",
		rateLimit({ name: "webhook-manage", limit: 30, windowSeconds: 3600 }),
		sValidator("param", WebhookEndpointParam, validationHook),
		async (c) => {
			const { endpointId } = c.req.valid("param");
			const [endpoint] = await db
				.select({
					id: schema.agentWebhookEndpoint.id,
					organizationId: schema.agentWebhookEndpoint.organizationId,
					yelloAgentUserId: schema.agentWebhookEndpoint.yelloAgentUserId,
					status: schema.agentWebhookEndpoint.status,
				})
				.from(schema.agentWebhookEndpoint)
				.where(eq(schema.agentWebhookEndpoint.id, endpointId))
				.limit(1);

			if (!endpoint) return c.json({ error: "Webhook endpoint not found" }, 404);

			const [member] = await db
				.select({ userId: schema.member.userId, organizationId: schema.member.organizationId })
				.from(schema.member)
				.where(
					and(
						eq(schema.member.userId, endpoint.yelloAgentUserId),
						eq(schema.member.organizationId, endpoint.organizationId),
					),
				)
				.limit(1);
			if (
				!member ||
				!(await canManageAgentEndpoint({
					caller: c.get("user"),
					agentSession: c.get("agentSession"),
					member,
				}))
			) {
				return c.json({ error: "You do not have permission to rotate this webhook endpoint" }, 403);
			}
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

	.delete("/:endpointId", sValidator("param", WebhookEndpointParam, validationHook), async (c) => {
		const { endpointId } = c.req.valid("param");
		const [endpoint] = await db
			.select({
				id: schema.agentWebhookEndpoint.id,
				organizationId: schema.agentWebhookEndpoint.organizationId,
				yelloAgentUserId: schema.agentWebhookEndpoint.yelloAgentUserId,
				status: schema.agentWebhookEndpoint.status,
			})
			.from(schema.agentWebhookEndpoint)
			.where(eq(schema.agentWebhookEndpoint.id, endpointId))
			.limit(1);

		if (!endpoint) return c.json({ error: "Webhook endpoint not found" }, 404);

		const [member] = await db
			.select({ userId: schema.member.userId, organizationId: schema.member.organizationId })
			.from(schema.member)
			.where(
				and(
					eq(schema.member.userId, endpoint.yelloAgentUserId),
					eq(schema.member.organizationId, endpoint.organizationId),
				),
			)
			.limit(1);
		if (
			!member ||
			!(await canManageAgentEndpoint({
				caller: c.get("user"),
				agentSession: c.get("agentSession"),
				member,
			}))
		) {
			return c.json({ error: "You do not have permission to revoke this webhook endpoint" }, 403);
		}
		if (endpoint.status !== "active") {
			return c.json({ id: endpoint.id, revoked: true });
		}

		const revokedAt = new Date();
		await db
			.update(schema.agentWebhookEndpoint)
			.set({ status: "revoked", revokedAt, updatedAt: revokedAt })
			.where(eq(schema.agentWebhookEndpoint.id, endpointId));

		return c.json({ id: endpoint.id, revoked: true, revokedAt: revokedAt.toISOString() });
	});

export default app;
