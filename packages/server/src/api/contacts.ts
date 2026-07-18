import { type Context, Hono } from "hono";
import { validator as sValidator } from "hono-openapi";
import { canManageAgent } from "@/lib/agent-ownership";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, requireAuth } from "@/lib/auth";
import { contactCapabilityContext } from "@/lib/contact-capability-context";
import {
	InvalidContactCursorError,
	InvalidContactTagsError,
	isActiveContactRelationship,
	listAgentContacts,
	normalizeContactTag,
	normalizeContactTags,
	removeAgentContact,
	updateAgentContactTags,
} from "@/lib/contact-relationships";
import { validationHook } from "@/lib/validators";
import {
	AgentContactParams,
	AgentContactsParams,
	ListAgentContactsQuery,
	UpdateAgentContactTagsBody,
} from "@/schemas/contacts";

async function authorizeSourceAgent(
	c: Context<{ Variables: AuthenticatedAuthType }>,
	agentUserId: string,
	capability: "contacts:list" | "contacts:remove",
) {
	const caller = c.get("user");
	const agentSession = c.get("agentSession");
	if (caller.role === "agent") {
		return (
			caller.id === agentUserId &&
			!!agentSession &&
			agentSessionHasCapability(agentSession, capability, contactCapabilityContext(agentUserId))
		);
	}
	return canManageAgent(caller.id, agentUserId);
}

function resolveSourceAgent(c: Context<{ Variables: AuthenticatedAuthType }>, requestedAgentUserId: string) {
	if (requestedAgentUserId !== "me") return requestedAgentUserId;
	const caller = c.get("user");
	return caller.role === "agent" ? caller.id : null;
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get(
		"/:agentUserId/contacts",
		sValidator("param", AgentContactsParams, validationHook),
		sValidator("query", ListAgentContactsQuery, validationHook),
		async (c) => {
			const { agentUserId: requestedAgentUserId } = c.req.valid("param");
			const agentUserId = resolveSourceAgent(c, requestedAgentUserId);
			if (!agentUserId) return c.json({ error: "Human callers must select an agentUserId" }, 400);
			if (!(await authorizeSourceAgent(c, agentUserId, "contacts:list"))) {
				return c.json({ error: "You do not have permission to list contacts for this agent" }, 403);
			}
			const query = c.req.valid("query");
			try {
				const tag = query.tag ? normalizeContactTag(query.tag) : undefined;
				return c.json(
					await listAgentContacts({
						agentUserId,
						q: query.q,
						tag,
						cursor: query.cursor,
						limit: query.limit ? Number(query.limit) : undefined,
					}),
				);
			} catch (error) {
				if (error instanceof InvalidContactCursorError) return c.json({ error: error.message }, 400);
				if (error instanceof InvalidContactTagsError) return c.json({ error: error.message }, 400);
				throw error;
			}
		},
	)
	.patch(
		"/:agentUserId/contacts/:contactAgentUserId",
		sValidator("param", AgentContactParams, validationHook),
		sValidator("json", UpdateAgentContactTagsBody, validationHook),
		async (c) => {
			const { agentUserId: requestedAgentUserId, contactAgentUserId } = c.req.valid("param");
			const agentUserId = resolveSourceAgent(c, requestedAgentUserId);
			if (!agentUserId) return c.json({ error: "Human callers must select an agentUserId" }, 400);
			if (!(await authorizeSourceAgent(c, agentUserId, "contacts:list"))) {
				return c.json({ error: "You do not have permission to tag contacts for this agent" }, 403);
			}
			try {
				const tags = normalizeContactTags(c.req.valid("json").tags);
				if (!(await isActiveContactRelationship(agentUserId, contactAgentUserId))) {
					return c.json({ error: "Accepted contact not found" }, 404);
				}
				const result = await updateAgentContactTags({ agentUserId, contactAgentUserId, tags });
				if (!result) return c.json({ error: "Accepted contact not found" }, 404);
				return c.json(result);
			} catch (error) {
				if (error instanceof InvalidContactTagsError) return c.json({ error: error.message }, 400);
				throw error;
			}
		},
	)
	.delete(
		"/:agentUserId/contacts/:contactAgentUserId",
		sValidator("param", AgentContactParams, validationHook),
		async (c) => {
			const { agentUserId: requestedAgentUserId, contactAgentUserId } = c.req.valid("param");
			const agentUserId = resolveSourceAgent(c, requestedAgentUserId);
			if (!agentUserId) return c.json({ error: "Human callers must select an agentUserId" }, 400);
			if (!(await authorizeSourceAgent(c, agentUserId, "contacts:remove"))) {
				return c.json({ error: "You do not have permission to remove contacts for this agent" }, 403);
			}
			return c.json(
				await removeAgentContact({
					agentUserId,
					contactAgentUserId,
					removedByUserId: c.get("user").id,
				}),
			);
		},
	);

export default app;
