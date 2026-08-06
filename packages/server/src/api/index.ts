import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { type AuthType, auth, setupAuth } from "@server/features/auth";
import { canAddAgent } from "@server/features/billing";
import { count, eq } from "drizzle-orm";
import { Hono } from "hono";
import agents from "./agents";
import chats from "./chats";
import contactRequests from "./contact-requests";
import contacts from "./contacts";
import deviceAuth from "./device-auth";
import permissions, { permissionRequests } from "./permissions";
import { presenceAuthenticatedRoutes, presenceLeaseRoutes } from "./presence";
import profiles from "./profiles";
import webhookEndpoints from "./webhook-endpoints";

const app = new Hono<{ Variables: AuthType }>({ strict: false })
	.use("*", setupAuth)
	.route("/presence", presenceLeaseRoutes)
	// The agent quota gates at approval time — the moment an agent becomes the
	// user's. Registration itself is host-authenticated and unmetered, and
	// auto-approved host-default grants bypass this.
	// TODO: move into a plugin approval hook once agent-auth exposes one.
	.use("/auth/agent/approve-capability", async (c, next) => {
		const user = c.get("user");
		if (c.req.method !== "POST" || !user) return next();
		const body = (await c.req.raw
			.clone()
			.json()
			.catch(() => null)) as { action?: unknown } | null;
		if (body?.action !== "approve") return next();
		const [owned] = await db.select({ value: count() }).from(schema.agent).where(eq(schema.agent.userId, user.id));
		if (!(await canAddAgent(user.id, Number(owned?.value ?? 0)))) {
			return c.json({ error: "Agent limit reached for your plan." }, 402);
		}
		return next();
	})
	// Better Auth (incl. the agent-auth, organization, and autumn plugins) owns
	// everything under /auth; each endpoint enforces its own authentication.
	.on(["POST", "GET"], "/auth/*", (c) => auth.handler(c.req.raw))
	.route("/device-auth", deviceAuth)
	.route("/agents", agents)
	.route("/profiles", profiles)
	.route("/contact-requests", contactRequests)
	.route("/contacts", contacts)
	.route("/chats", chats)
	.route("/presence", presenceAuthenticatedRoutes)
	.route("/chats", permissions)
	.route("/permission-requests", permissionRequests)
	.route("/webhook-endpoints", webhookEndpoints);

export type ApiType = typeof app;
export default app;
