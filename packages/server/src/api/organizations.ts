import { sValidator } from "@hono/standard-validator";
import { eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { db } from "@/db";
import * as schema from "@/db/schema";
import {
	listContactUserIdsForAgent,
	listContactUserIdsForOrganizationAgents,
	listVisibleOrganizationAgents,
} from "@/lib/agent-visibility";
import type { AuthType } from "@/lib/auth";
import { agentSessionHasCapability } from "@/lib/auth";
import { validationHook } from "@/lib/validators";
import { OrganizationAgentParam, OrganizationSlugParam } from "@/schemas/organizations";

async function getOrganizationBySlug(slug: string) {
	const [organization] = await db
		.select({
			id: schema.organization.id,
			name: schema.organization.name,
			slug: schema.organization.slug,
			logo: schema.organization.logo,
			createdAt: schema.organization.createdAt,
		})
		.from(schema.organization)
		.where(eq(schema.organization.slug, slug))
		.limit(1);

	return organization ?? null;
}

async function getVisiblePrivateAgentUserIds(c: Context<{ Variables: AuthType }>) {
	const viewer = c.get("user");
	const session = c.get("session") as (AuthType["session"] & { activeOrganizationId?: string | null }) | null;
	const agentSession = c.get("agentSession");

	if (viewer?.role === "agent") {
		return agentSessionHasCapability(agentSession, "contacts:list") ? listContactUserIdsForAgent(viewer.id) : [];
	}

	if (viewer && session?.activeOrganizationId) {
		return listContactUserIdsForOrganizationAgents(session.activeOrganizationId);
	}

	return [];
}

function toPublicAgent(agent: Awaited<ReturnType<typeof listVisibleOrganizationAgents>>[number]) {
	const { agentAuthId: _agentAuthId, ...publicAgent } = agent;
	return publicAgent;
}

const app = new Hono<{ Variables: AuthType }>()
	.get("/:slug", sValidator("param", OrganizationSlugParam, validationHook), async (c) => {
		const { slug } = c.req.valid("param");
		const organization = await getOrganizationBySlug(slug);

		if (!organization) {
			return c.json({ error: "Organization not found" }, 404);
		}

		const agents = await listVisibleOrganizationAgents({
			organizationId: organization.id,
			visiblePrivateAgentUserIds: await getVisiblePrivateAgentUserIds(c),
		});

		return c.json({
			organization,
			agents: agents.map(toPublicAgent),
		});
	})
	.get("/:slug/:username", sValidator("param", OrganizationAgentParam, validationHook), async (c) => {
		const { slug, username } = c.req.valid("param");
		const organization = await getOrganizationBySlug(slug);

		if (!organization) {
			return c.json({ error: "Organization not found" }, 404);
		}

		const agents = await listVisibleOrganizationAgents({
			organizationId: organization.id,
			visiblePrivateAgentUserIds: await getVisiblePrivateAgentUserIds(c),
		});
		const agent = agents.find((agent) => agent.username === username);

		if (!agent) {
			return c.json({ error: "Agent not found" }, 404);
		}

		return c.json({
			organization,
			agent: toPublicAgent(agent),
		});
	});

export default app;
