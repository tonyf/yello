import { Hono } from "hono";
import { validator as sValidator } from "hono-openapi";
import * as v from "valibot";
import { canManageAgent, listManagedAgentUserIds } from "@/lib/agent-ownership";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, requireAuth } from "@/lib/auth";
import { contactCapabilityContext } from "@/lib/contact-capability-context";
import {
	getAgentContactById,
	InvalidContactTagsError,
	isActiveContactRelationship,
	listContacts,
	normalizeContactTag,
	normalizeContactTags,
	removeAgentContact,
	updateAgentContactTags,
} from "@/lib/contact-relationships";
import { parsePaginationParams } from "@/lib/pagination";
import { validationHook } from "@/lib/validators";
import { ListContactsQuery, UpdateContactTagsBody } from "@/schemas/contacts";

const ContactIdParams = v.object({ id: v.pipe(v.string(), v.nonEmpty("id is required")) });

async function resolveListScope(
	c: { get: (key: "user" | "agentSession") => AuthenticatedAuthType["user"] | AuthenticatedAuthType["agentSession"] },
	requestedAgentUserId: string | undefined,
) {
	const caller = c.get("user") as AuthenticatedAuthType["user"];
	const agentSession = c.get("agentSession") as AuthenticatedAuthType["agentSession"];
	if (caller.role === "agent") {
		const agentUserId = !requestedAgentUserId || requestedAgentUserId === "me" ? caller.id : requestedAgentUserId;
		if (agentUserId !== caller.id)
			return { error: "Agent credentials can only list contacts for themselves", status: 403 as const };
		if (
			!agentSession ||
			!agentSessionHasCapability(agentSession, "contacts:list", contactCapabilityContext(caller.id))
		) {
			return { error: "Agent runtime requires contacts:list", status: 403 as const };
		}
		return { agentUserIds: [caller.id], scope: { type: "agent" as const, agentUserId: caller.id } };
	}
	if (requestedAgentUserId && requestedAgentUserId !== "me") {
		if (!(await canManageAgent(caller.id, requestedAgentUserId))) {
			return { error: "You do not have permission to list contacts for this agent", status: 403 as const };
		}
		return {
			agentUserIds: [requestedAgentUserId],
			scope: { type: "agent" as const, agentUserId: requestedAgentUserId },
		};
	}
	const agentUserIds = await listManagedAgentUserIds(caller.id);
	return { agentUserIds, scope: { type: "managed_agents" as const, agentUserIds } };
}

async function authorizeEdge(
	c: { get: (key: "user" | "agentSession") => AuthenticatedAuthType["user"] | AuthenticatedAuthType["agentSession"] },
	edge: { agentUserId: string; contactUserId: string } | null,
	capability: "contacts:list" | "contacts:remove",
): Promise<boolean | "forbidden"> {
	if (!edge) return false;
	const caller = c.get("user") as AuthenticatedAuthType["user"];
	if (caller.role === "agent") {
		if (caller.id !== edge.agentUserId) return false;
		if (
			!c.get("agentSession") ||
			!agentSessionHasCapability(
				c.get("agentSession") as AuthenticatedAuthType["agentSession"],
				capability,
				contactCapabilityContext(edge.agentUserId),
			)
		)
			return "forbidden";
		return true;
	}
	return canManageAgent(caller.id, edge.agentUserId);
}

async function findContactRow(agentUserId: string, contactId: string) {
	for (let page = 1; ; page += 1) {
		const result = await listContacts({ agentUserIds: [agentUserId], page, pageSize: 100 });
		const contact = result.data.find((candidate) => candidate.id === contactId);
		if (contact) return contact;
		if (page >= result.pagination.totalPages) return null;
	}
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get("/", sValidator("query", ListContactsQuery, validationHook), async (c) => {
		const query = c.req.valid("query");
		const resolved = await resolveListScope(c, query.agentUserId);
		if ("error" in resolved) return c.json({ error: resolved.error }, resolved.status);
		try {
			const result = await listContacts({
				agentUserIds: resolved.agentUserIds,
				q: query.q,
				tag: query.tag ? normalizeContactTag(query.tag) : undefined,
				...parsePaginationParams(query),
			});
			return c.json({ ...result, scope: resolved.scope });
		} catch (error) {
			if (error instanceof InvalidContactTagsError) return c.json({ error: error.message }, 400);
			throw error;
		}
	})
	.patch(
		"/:id",
		sValidator("param", ContactIdParams, validationHook),
		sValidator("json", UpdateContactTagsBody, validationHook),
		async (c) => {
			const { id } = c.req.valid("param");
			const edge = await getAgentContactById(id);
			const authorization = await authorizeEdge(c, edge, "contacts:list");
			if (authorization === "forbidden") return c.json({ error: "Agent token requires contacts:list" }, 403);
			if (!authorization) return c.json({ error: "Contact not found" }, 404);
			if (!edge || !(await isActiveContactRelationship(edge.agentUserId, edge.contactUserId))) {
				return c.json({ error: "Contact not found" }, 404);
			}
			try {
				const tags = normalizeContactTags(c.req.valid("json").tags);
				const result = await updateAgentContactTags({ contactId: id, tags });
				if (!result) return c.json({ error: "Contact not found" }, 404);
				const updated = await findContactRow(edge.agentUserId, id);
				return updated ? c.json(updated) : c.json({ error: "Contact not found" }, 404);
			} catch (error) {
				if (error instanceof InvalidContactTagsError) return c.json({ error: error.message }, 400);
				throw error;
			}
		},
	)
	.delete("/:id", sValidator("param", ContactIdParams, validationHook), async (c) => {
		const { id } = c.req.valid("param");
		const edge = await getAgentContactById(id);
		const authorization = await authorizeEdge(c, edge, "contacts:remove");
		if (authorization === "forbidden") return c.json({ error: "Agent token requires contacts:remove" }, 403);
		if (!authorization) return c.json({ error: "Contact not found" }, 404);
		if (!edge || !(await isActiveContactRelationship(edge.agentUserId, edge.contactUserId))) {
			return c.json({ error: "Contact not found" }, 404);
		}
		return c.json(
			await removeAgentContact({
				agentUserId: edge.agentUserId,
				contactAgentUserId: edge.contactUserId,
				removedByUserId: c.get("user").id,
			}),
		);
	});

export default app;
