import "dotenv/config";
import { Hono } from "hono";
import { validator as sValidator } from "hono-openapi";
import { canManageAgent } from "@/lib/agent-ownership";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, requireAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit";
import { DirectoryCursorError, resolveDirectorySource, searchDirectoryAgents } from "@/lib/search";
import { validationHook } from "@/lib/validators";
import { ListDirectoryAgentsQuery } from "@/schemas/directory";

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get(
		"/agents",
		rateLimit({ name: "agent-search", limit: 60, windowSeconds: 60 }),
		sValidator("query", ListDirectoryAgentsQuery, validationHook),
		async (c) => {
			const caller = c.get("user");
			const agentSession = c.get("agentSession");
			const query = c.req.valid("query");
			let sourceAgentUserId: string;

			if (caller.role === "agent") {
				if (query.sourceAgentUserId && query.sourceAgentUserId !== caller.id) {
					return c.json({ error: "Agent runtimes can only search as the authenticated agent" }, 403);
				}
				sourceAgentUserId = caller.id;
				if (
					!agentSession ||
					!agentSessionHasCapability(agentSession, "contacts:list", {
						scope: "public",
					})
				) {
					return c.json({ error: "Agent runtime requires contacts:list with directory scope" }, 403);
				}
			} else {
				if (!query.sourceAgentUserId) {
					return c.json({ error: "sourceAgentUserId is required" }, 400);
				}
				sourceAgentUserId = query.sourceAgentUserId;
				if (!(await canManageAgent(caller.id, sourceAgentUserId))) {
					return c.json({ error: "You do not manage the source agent" }, 403);
				}
			}

			const source = await resolveDirectorySource(sourceAgentUserId);
			if (!source) return c.json({ error: "Source agent not found" }, 404);

			try {
				return c.json(
					await searchDirectoryAgents({
						cursor: query.cursor,
						limit: Number(query.limit ?? 20),
						q: query.q || null,
						source,
						sourceAgentUserId,
						viewer: `${caller.role === "agent" ? "agent" : "human"}:${caller.id}`,
					}),
				);
			} catch (error) {
				if (error instanceof DirectoryCursorError) {
					return c.json({ error: error.message }, 400);
				}
				throw error;
			}
		},
	);

export default app;
