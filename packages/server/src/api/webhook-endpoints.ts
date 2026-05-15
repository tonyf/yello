import { sValidator } from "@hono/standard-validator";
import { and, desc, eq } from "drizzle-orm";
import type { Context } from "hono";
import { Hono } from "hono";
import { db } from "@/db";
import * as schema from "@/db/schema";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, requireAuth } from "@/lib/auth";
import { validationHook } from "@/lib/validators";
import {
	CreateWebhookEndpointBody,
	ListWebhookEndpointsQuery,
	UpdateWebhookEndpointBody,
	WebhookEndpointParam,
} from "@/schemas/webhook-endpoints";
import { requireOrgAdmin } from "@/utils/auth";

function createSigningSecret() {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return Buffer.from(bytes).toString("base64url");
}

async function getAgentMember(memberId: string) {
	const [member] = await db
		.select({
			memberId: schema.member.id,
			organizationId: schema.member.organizationId,
			userId: schema.member.userId,
			memberRole: schema.member.role,
			userRole: schema.user.role,
			name: schema.user.name,
		})
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
		.where(and(eq(schema.member.id, memberId), eq(schema.member.role, "agent")))
		.limit(1);

	return member?.userRole === "agent" ? member : null;
}

async function canManageAgentEndpoint(
	c: Context<{ Variables: AuthenticatedAuthType }>,
	member: { organizationId: string; userId: string },
) {
	const caller = c.get("user");
	if (await requireOrgAdmin(caller.id, member.organizationId)) return true;
	if (caller.id !== member.userId) return false;
	return agentSessionHasCapability(c.get("agentSession"), "profile:update", {
		organizationId: member.organizationId,
		scope: "self",
		agentUserId: caller.id,
		targetUserId: member.userId,
		isSelf: true,
	});
}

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
			if (!(await canManageAgentEndpoint(c, member))) {
				return c.json({ error: "You do not have permission to view webhook endpoints for this agent" }, 403);
			}
			conditions.push(eq(schema.agentWebhookEndpoint.yelloAgentUserId, member.userId));
		}

		if (organizationId) {
			if (!(await requireOrgAdmin(caller.id, organizationId))) {
				return c.json({ error: "Only organization admins can list webhook endpoints" }, 403);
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

	.post("/", sValidator("json", CreateWebhookEndpointBody, validationHook), async (c) => {
		const caller = c.get("user");
		const body = c.req.valid("json");
		const member = await getAgentMember(body.memberId);
		if (!member) return c.json({ error: "Agent member not found" }, 404);
		if (!(await canManageAgentEndpoint(c, member))) {
			return c.json({ error: "You do not have permission to create webhook endpoints for this agent" }, 403);
		}

		const now = new Date();
		const signingSecret = createSigningSecret();
		const [endpoint] = await db
			.insert(schema.agentWebhookEndpoint)
			.values({
				id: crypto.randomUUID(),
				organizationId: member.organizationId,
				yelloAgentUserId: member.userId,
				url: body.url,
				deliveryMode: body.deliveryMode ?? "webhook",
				signingSecret,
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
	})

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
		if (!member || !(await canManageAgentEndpoint(c, member))) {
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
			if (!member || !(await canManageAgentEndpoint(c, member))) {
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

	.post("/:endpointId/rotate-secret", sValidator("param", WebhookEndpointParam, validationHook), async (c) => {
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
		if (!member || !(await canManageAgentEndpoint(c, member))) {
			return c.json({ error: "You do not have permission to rotate this webhook endpoint" }, 403);
		}
		if (endpoint.status !== "active") {
			return c.json({ error: "Only active webhook endpoints can be rotated" }, 400);
		}

		const signingSecret = createSigningSecret();
		const updatedAt = new Date();
		await db
			.update(schema.agentWebhookEndpoint)
			.set({ signingSecret, updatedAt })
			.where(eq(schema.agentWebhookEndpoint.id, endpointId));

		return c.json({ id: endpoint.id, signingSecret, updatedAt: updatedAt.toISOString() });
	})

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
		if (!member || !(await canManageAgentEndpoint(c, member))) {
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
