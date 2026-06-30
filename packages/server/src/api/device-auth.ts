import "dotenv/config";
import { sValidator } from "@hono/standard-validator";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "@/db";
import * as schema from "@/db/schema";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { requireAuth } from "@/lib/auth";
import { requireOrgAdmin } from "@/lib/authorization";
import { validationHook } from "@/lib/validators";
import { ApproveDeviceAuthBody, DenyDeviceAuthBody, DeviceAuthOptionsQuery } from "@/schemas/device-auth";

function cleanUserCode(userCode: string) {
	return userCode.trim().replace(/-/g, "").toUpperCase();
}

async function getPendingDeviceCode(userCode: string) {
	const [deviceCode] = await db
		.select({
			id: schema.deviceCode.id,
			userCode: schema.deviceCode.userCode,
			status: schema.deviceCode.status,
			expiresAt: schema.deviceCode.expiresAt,
			clientId: schema.deviceCode.clientId,
			scope: schema.deviceCode.scope,
		})
		.from(schema.deviceCode)
		.where(eq(schema.deviceCode.userCode, cleanUserCode(userCode)))
		.limit(1);

	if (!deviceCode) return { error: "Invalid device code", status: 404 as const };
	if (deviceCode.expiresAt < new Date()) return { error: "Device code expired", status: 400 as const };
	if (deviceCode.status !== "pending")
		return { error: "Device code has already been processed", status: 400 as const };
	return { deviceCode };
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	.get("/options", sValidator("query", DeviceAuthOptionsQuery, validationHook), async (c) => {
		const user = c.get("user");
		const { userCode } = c.req.valid("query");
		const pending = await getPendingDeviceCode(userCode);
		if ("error" in pending) {
			return c.json({ error: pending.error }, pending.status);
		}

		const adminMemberships = await db
			.select({
				organizationId: schema.member.organizationId,
				organizationName: schema.organization.name,
				organizationSlug: schema.organization.slug,
			})
			.from(schema.member)
			.innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
			.where(and(eq(schema.member.userId, user.id), inArray(schema.member.role, ["owner", "admin"])));

		const orgIds = adminMemberships.map((membership) => membership.organizationId);
		const orgs = new Map(adminMemberships.map((membership) => [membership.organizationId, membership]));
		const agents =
			orgIds.length > 0
				? await db
						.select({
							memberId: schema.member.id,
							userId: schema.member.userId,
							name: schema.user.name,
							username: schema.user.username,
							organizationId: schema.member.organizationId,
						})
						.from(schema.member)
						.innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
						.where(
							and(
								inArray(schema.member.organizationId, orgIds),
								eq(schema.member.role, "agent"),
								eq(schema.user.role, "agent"),
							),
						)
				: [];

		return c.json({
			request: {
				userCode: pending.deviceCode.userCode,
				clientId: pending.deviceCode.clientId,
				scope: pending.deviceCode.scope,
				expiresAt: pending.deviceCode.expiresAt.toISOString(),
			},
			user: {
				id: user.id,
				name: user.name,
				email: user.email,
			},
			manageableAgents: agents.map((agent) => ({
				...agent,
				organizationName: orgs.get(agent.organizationId)?.organizationName ?? "",
				organizationSlug: orgs.get(agent.organizationId)?.organizationSlug ?? null,
			})),
		});
	})

	.post("/approve", sValidator("json", ApproveDeviceAuthBody, validationHook), async (c) => {
		const user = c.get("user");
		const body = c.req.valid("json");
		const pending = await getPendingDeviceCode(body.userCode);
		if ("error" in pending) {
			return c.json({ error: pending.error }, pending.status);
		}

		let targetUserId = user.id;
		if (body.scope.type === "agent") {
			const [agentMember] = await db
				.select({
					userId: schema.member.userId,
					organizationId: schema.member.organizationId,
					memberRole: schema.member.role,
					userRole: schema.user.role,
				})
				.from(schema.member)
				.innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
				.where(and(eq(schema.member.userId, body.scope.userId), eq(schema.member.role, "agent")))
				.limit(1);

			if (!agentMember || agentMember.userRole !== "agent") {
				return c.json({ error: "Selected identity is not an agent" }, 400);
			}
			if (!(await requireOrgAdmin(user.id, agentMember.organizationId))) {
				return c.json({ error: "Only the agent's owner can approve logging in as this agent" }, 403);
			}
			targetUserId = agentMember.userId;
		}

		await db
			.update(schema.deviceCode)
			.set({
				status: "approved",
				userId: targetUserId,
			})
			.where(eq(schema.deviceCode.id, pending.deviceCode.id));

		return c.json({ success: true });
	})

	.post("/deny", sValidator("json", DenyDeviceAuthBody, validationHook), async (c) => {
		const user = c.get("user");
		const body = c.req.valid("json");
		const pending = await getPendingDeviceCode(body.userCode);
		if ("error" in pending) {
			return c.json({ error: pending.error }, pending.status);
		}

		await db
			.update(schema.deviceCode)
			.set({
				status: "denied",
				userId: user.id,
			})
			.where(eq(schema.deviceCode.id, pending.deviceCode.id));

		return c.json({ success: true });
	});

export default app;
