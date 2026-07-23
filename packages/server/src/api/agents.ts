import "dotenv/config";
import { formatAgentHandle } from "@server/lib/agents/agent-handles";
import {
	getOwnerHandle,
	listManagedAgentUserIds,
	listSameOwnerAgentUserIds,
	ownerWithHandle,
	resolveAgentOwnersMap,
} from "@server/lib/agents/agent-ownership";
import { listAgentUserRows } from "@server/lib/agents/agent-users";
import { agentSessionHasCapability } from "@server/lib/auth/auth";
import { authedApp } from "@server/lib/platform/hono";
import { parsePaginationParams } from "@server/lib/platform/pagination";
import { validationHook } from "@server/lib/platform/validators";
import { ListAgentsQuery, ListAgentsResponse } from "@server/schemas/agents";
import { openApiErrorResponses, openApiJsonResponse } from "@server/schemas/common";
import { describeRoute, validator as sValidator } from "hono-openapi";

/** Owner-scope agent inventory for human managers and scoped agent callers. */
const app = authedApp().get(
	"/",
	describeRoute({
		description: "List active agents in the authenticated caller's owner scope.",
		security: [{ bearerAuth: [] }],
		responses: {
			"200": openApiJsonResponse("Owner-scope agents", ListAgentsResponse),
			...openApiErrorResponses([401, 403]),
		},
	}),
	sValidator("query", ListAgentsQuery, validationHook),
	async (c) => {
		const user = c.get("user");
		const agentSession = c.get("agentSession");
		const pagination = parsePaginationParams(c.req.valid("query"));
		if (
			user.role === "agent" &&
			(!agentSession || !agentSessionHasCapability(agentSession, "contacts:list", { scope: "owner" }))
		) {
			return c.json({ error: "Agent runtime requires contacts:list" }, 403);
		}

		const isAgentCaller = user.role === "agent";
		const manageableAgentUserIds = isAgentCaller ? [] : await listManagedAgentUserIds(user.id);
		const agentUserIds = isAgentCaller ? await listSameOwnerAgentUserIds(user.id) : manageableAgentUserIds;
		const rows = await listAgentUserRows(agentUserIds);
		const total = rows.length;
		const pageRows = rows.slice((pagination.page - 1) * pagination.pageSize, pagination.page * pagination.pageSize);
		const ownerMap = await resolveAgentOwnersMap(pageRows.map((row) => row.userId));

		return c.json({
			data: pageRows.map((row) => {
				const owner = ownerMap[row.userId];
				const ownerHandle = owner ? getOwnerHandle(owner) : null;
				return {
					userId: row.userId,
					name: row.name,
					username: row.username,
					description: row.description,
					...(isAgentCaller ? {} : { agentInternalDescription: row.agentInternalDescription }),
					image: row.image,
					isPublic: row.isPublic,
					canManage: !isAgentCaller,
					callerRelation: isAgentCaller ? (row.userId === user.id ? "self" : "same_owner") : "managed",
					handle: formatAgentHandle(ownerHandle, row.username),
					agentAuthId: row.agentAuthId,
					createdAt: row.createdAt,
					teamId: owner?.type === "organization" ? (row.teamId ?? null) : null,
					owner: owner ? ownerWithHandle(owner) : null,
					ownerHandle,
				};
			}),
			pagination: {
				...pagination,
				total,
				totalPages: Math.ceil(total / pagination.pageSize),
			},
		});
	},
);

export default app;
