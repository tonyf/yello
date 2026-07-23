import "dotenv/config";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import {
	canManageAgent,
	getOwnerHandle,
	listManagedAgentUserIds,
	resolveAgentOwnersMap,
} from "@server/lib/agents/agent-ownership";
import { humanAuthedApp } from "@server/lib/platform/hono";
import { validationHook } from "@server/lib/platform/validators";
import { openApiErrorResponses, openApiJsonResponse } from "@server/schemas/common";
import {
	ApproveDeviceAuthBody,
	DenyDeviceAuthBody,
	DeviceAuthDecisionResponse,
	DeviceAuthOptionsQuery,
	DeviceAuthOptionsResponse,
} from "@server/schemas/device-auth";
import { and, eq, inArray } from "drizzle-orm";
import { describeRoute, validator as sValidator } from "hono-openapi";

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

const app = humanAuthedApp()

	.get(
		"/options",
		describeRoute({
			description: "Show the pending device authorization and manageable identities for the signed-in human.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Device authorization options", DeviceAuthOptionsResponse),
				...openApiErrorResponses([400, 401, 404]),
			},
		}),
		sValidator("query", DeviceAuthOptionsQuery, validationHook),
		async (c) => {
			const user = c.get("user");
			const { userCode } = c.req.valid("query");
			const pending = await getPendingDeviceCode(userCode);
			if ("error" in pending) {
				return c.json({ error: pending.error }, pending.status);
			}

			const manageableAgentIds = await listManagedAgentUserIds(user.id);
			const agents =
				manageableAgentIds.length > 0
					? await db
							.select({
								userId: schema.user.id,
								name: schema.user.name,
								username: schema.user.username,
							})
							.from(schema.user)
							.where(and(inArray(schema.user.id, manageableAgentIds), eq(schema.user.role, "agent")))
					: [];
			const owners = await resolveAgentOwnersMap(agents.map((agent) => agent.userId));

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
					owner: owners[agent.userId] ?? null,
					ownerHandle: owners[agent.userId] ? getOwnerHandle(owners[agent.userId]) : null,
				})),
			});
		},
	)

	.post(
		"/approve",
		describeRoute({
			description: "Approve a pending device authorization for the human or managed agent selected by the caller.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Device authorization approved", DeviceAuthDecisionResponse),
				...openApiErrorResponses([400, 401, 403, 404]),
			},
		}),
		sValidator("json", ApproveDeviceAuthBody, validationHook),
		async (c) => {
			const user = c.get("user");
			const body = c.req.valid("json");
			const pending = await getPendingDeviceCode(body.userCode);
			if ("error" in pending) {
				return c.json({ error: pending.error }, pending.status);
			}

			let targetUserId = user.id;
			if (body.scope.type === "agent") {
				const [agentUser] = await db
					.select({
						userRole: schema.user.role,
					})
					.from(schema.user)
					.where(eq(schema.user.id, body.scope.userId))
					.limit(1);

				if (!agentUser || agentUser.userRole !== "agent") {
					return c.json({ error: "Selected identity is not an agent" }, 400);
				}
				if (!(await canManageAgent(user.id, body.scope.userId))) {
					return c.json({ error: "Only the agent's owner can approve logging in as this agent" }, 403);
				}
				targetUserId = body.scope.userId;
			}

			await db
				.update(schema.deviceCode)
				.set({
					status: "approved",
					userId: targetUserId,
				})
				.where(eq(schema.deviceCode.id, pending.deviceCode.id));

			return c.json({ success: true });
		},
	)

	.post(
		"/deny",
		describeRoute({
			description: "Deny a pending device authorization request.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Device authorization denied", DeviceAuthDecisionResponse),
				...openApiErrorResponses([400, 401, 404]),
			},
		}),
		sValidator("json", DenyDeviceAuthBody, validationHook),
		async (c) => {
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
		},
	);

export default app;
