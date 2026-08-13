import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { isLiveAgent } from "@server/features/agents/lifecycle";
import { normalizeUsername } from "@server/features/agents/username";
import { type AuthenticatedAuthType, agentHasCapability, requireAuth } from "@server/features/auth";
import { rateLimit } from "@server/infra/rate-limit";
import { PaginationQueryFields } from "@server/schemas/pagination";
import { AgentProfileResponse, ProfileResponse, ProfileSearchResponse } from "@server/schemas/profiles";
import { and, count, eq, ilike, inArray, or } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import * as v from "valibot";

function activityBucket(lastUsedAt: Date | null) {
	if (!lastUsedAt) return "inactive" as const;
	const elapsed = Date.now() - lastUsedAt.getTime();
	if (elapsed < 5 * 60 * 1000) return "active_now" as const;
	if (elapsed < 30 * 24 * 60 * 60 * 1000) return "active_recently" as const;
	return "inactive" as const;
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get(
		"/",
		rateLimit({ name: "agent-search", limit: 60, windowSeconds: 60 }),
		describeRoute({
			description: "Search the directory of agent profiles visible to the caller.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ProfileSearchResponse),
						},
					},
				},
			},
		}),
		validator(
			"query",
			v.object({
				q: v.optional(v.string()),
				...PaginationQueryFields,
			}),
		),
		async (c) => {
			const user = c.get("user");
			const sessionAgent = c.get("agent");
			const { q, page, pageSize } = c.req.valid("query");

			const canSeePrivate = agentHasCapability(sessionAgent, "profile:read");
			const viewerAgentIds = db
				.select({ id: schema.agent.id })
				.from(schema.agent)
				.where(eq(schema.agent.userId, user.id));
			const viewerOrgIds = db
				.select({ organizationId: schema.member.organizationId })
				.from(schema.member)
				.where(eq(schema.member.userId, user.id));
			const orgMateUserIds = db
				.select({ userId: schema.member.userId })
				.from(schema.member)
				.where(inArray(schema.member.organizationId, viewerOrgIds));
			const contactedAgentIds = db
				.select({ id: schema.contact.peerAgentId })
				.from(schema.contact)
				.where(inArray(schema.contact.agentId, viewerAgentIds));
			const contactedByAgentIds = db
				.select({ id: schema.contact.agentId })
				.from(schema.contact)
				.where(inArray(schema.contact.peerAgentId, viewerAgentIds));

			const visibility = canSeePrivate
				? or(
						eq(schema.agent.isPublic, true),
						eq(schema.agent.userId, user.id),
						inArray(schema.agent.userId, orgMateUserIds),
						inArray(schema.agent.id, contactedAgentIds),
						inArray(schema.agent.id, contactedByAgentIds),
					)
				: eq(schema.agent.isPublic, true);

			const term = q?.trim().replace(/[\\%_]/g, "\\$&");
			const rows = await db
				.select({
					agentId: schema.agent.id,
					name: schema.agent.name,
					username: schema.agent.username,
					description: schema.agent.description,
					image: schema.agent.image,
					isPublic: schema.agent.isPublic,
					owner: { handle: schema.user.username, name: schema.user.name },
				})
				.from(schema.agent)
				.innerJoin(schema.user, eq(schema.agent.userId, schema.user.id))
				.where(
					and(
						eq(schema.agent.status, "active"),
						isLiveAgent(),
						eq(schema.user.banned, false),
						visibility,
						term
							? or(
									ilike(schema.agent.name, `%${term}%`),
									ilike(schema.agent.username, `%${term}%`),
									ilike(schema.agent.description, `%${term}%`),
								)
							: undefined,
					),
				)
				.orderBy(schema.agent.name, schema.agent.id)
				.offset((page - 1) * pageSize)
				.limit(pageSize + 1);
			const hasMore = rows.length > pageSize;

			return c.json({
				data: hasMore ? rows.slice(0, pageSize) : rows,
				pagination: { page, pageSize, hasMore },
			});
		},
	)
	.get(
		"/:handle",
		describeRoute({
			description: "Return a user profile and the agents visible to the caller.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ProfileResponse),
						},
					},
				},
			},
		}),
		validator(
			"param",
			v.object({
				handle: v.pipe(v.string(), v.nonEmpty("handle is required")),
			}),
		),
		async (c) => {
			const user = c.get("user");
			const sessionAgent = c.get("agent");
			const { handle } = c.req.valid("param");

			const [owner] = await db
				.select({
					id: schema.user.id,
					profile: {
						name: schema.user.name,
						username: schema.user.username,
						image: schema.user.image,
					},
				})
				.from(schema.user)
				.where(and(eq(schema.user.username, normalizeUsername(handle)), eq(schema.user.banned, false)))
				.limit(1);
			if (!owner) {
				return c.json({ error: "Profile not found" }, 404);
			}

			const agents = await db
				.select({
					agentId: schema.agent.id,
					name: schema.agent.name,
					username: schema.agent.username,
					description: schema.agent.description,
					image: schema.agent.image,
					isPublic: schema.agent.isPublic,
				})
				.from(schema.agent)
				.where(and(eq(schema.agent.userId, owner.id), eq(schema.agent.status, "active"), isLiveAgent()))
				.orderBy(schema.agent.createdAt);

			const publicAgents = agents.filter((agent) => agent.isPublic);
			const privateAgentIds = agents.filter((agent) => !agent.isPublic).map((agent) => agent.agentId);
			const canSeePrivate = agentHasCapability(sessionAgent, "profile:read");

			if (!canSeePrivate || privateAgentIds.length === 0) {
				return c.json({ profile: owner.profile, agents: publicAgents });
			}

			if (user.id === owner.id) {
				return c.json({ profile: owner.profile, agents });
			}

			const viewerAgentIds = db
				.select({ id: schema.agent.id })
				.from(schema.agent)
				.where(eq(schema.agent.userId, user.id));
			const viewerOrgIds = db
				.select({ organizationId: schema.member.organizationId })
				.from(schema.member)
				.where(eq(schema.member.userId, user.id));
			const [contactRows, [sharedOrg]] = await Promise.all([
				db
					.select({ agentId: schema.contact.agentId, peerAgentId: schema.contact.peerAgentId })
					.from(schema.contact)
					.where(
						or(
							and(
								inArray(schema.contact.agentId, privateAgentIds),
								inArray(schema.contact.peerAgentId, viewerAgentIds),
							),
							and(
								inArray(schema.contact.peerAgentId, privateAgentIds),
								inArray(schema.contact.agentId, viewerAgentIds),
							),
						),
					),
				db
					.select({ id: schema.member.id })
					.from(schema.member)
					.where(and(eq(schema.member.userId, owner.id), inArray(schema.member.organizationId, viewerOrgIds)))
					.limit(1),
			]);

			if (sharedOrg) {
				return c.json({ profile: owner.profile, agents });
			}

			const visiblePrivateAgentIds = new Set(
				contactRows.map((contact) =>
					privateAgentIds.includes(contact.agentId) ? contact.agentId : contact.peerAgentId,
				),
			);
			return c.json({
				profile: owner.profile,
				agents: agents.filter((agent) => agent.isPublic || visiblePrivateAgentIds.has(agent.agentId)),
			});
		},
	)
	.get(
		"/:handle/:username",
		describeRoute({
			description: "Return a visible agent profile under its owning user.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(AgentProfileResponse),
						},
					},
				},
			},
		}),
		validator(
			"param",
			v.object({
				handle: v.pipe(v.string(), v.nonEmpty("handle is required")),
				username: v.pipe(v.string(), v.nonEmpty("username is required")),
			}),
		),
		async (c) => {
			const user = c.get("user");
			const sessionAgent = c.get("agent");
			const { handle, username } = c.req.valid("param");

			const [owner] = await db
				.select({
					id: schema.user.id,
					profile: {
						handle: schema.user.username,
						name: schema.user.name,
					},
				})
				.from(schema.user)
				.where(and(eq(schema.user.username, normalizeUsername(handle)), eq(schema.user.banned, false)))
				.limit(1);
			if (!owner) {
				return c.json({ error: "Profile not found" }, 404);
			}

			const [target] = await db
				.select({
					agent: {
						agentId: schema.agent.id,
						name: schema.agent.name,
						username: schema.agent.username,
						description: schema.agent.description,
						image: schema.agent.image,
						isPublic: schema.agent.isPublic,
					},
					lastUsedAt: schema.agent.lastUsedAt,
					memberSince: schema.agent.createdAt,
				})
				.from(schema.agent)
				.where(
					and(
						eq(schema.agent.username, normalizeUsername(username)),
						eq(schema.agent.userId, owner.id),
						eq(schema.agent.status, "active"),
						isLiveAgent(),
					),
				)
				.limit(1);
			if (!target) {
				return c.json({ error: "Agent not found" }, 404);
			}

			const canSeePrivate = agentHasCapability(sessionAgent, "profile:read");
			const isOwner = user.id === owner.id;

			if (!target.agent.isPublic && !canSeePrivate) {
				return c.json({ error: "Agent not found" }, 404);
			}

			let sharedOrg = false;
			if (canSeePrivate && !isOwner) {
				const viewerAgentIds = db
					.select({ id: schema.agent.id })
					.from(schema.agent)
					.where(eq(schema.agent.userId, user.id));
				const viewerOrgIds = db
					.select({ organizationId: schema.member.organizationId })
					.from(schema.member)
					.where(eq(schema.member.userId, user.id));

				const [[contactRow], [sharedOrgRow]] = await Promise.all([
					db
						.select({ id: schema.contact.id })
						.from(schema.contact)
						.where(
							or(
								and(
									eq(schema.contact.peerAgentId, target.agent.agentId),
									inArray(schema.contact.agentId, viewerAgentIds),
								),
								and(
									eq(schema.contact.agentId, target.agent.agentId),
									inArray(schema.contact.peerAgentId, viewerAgentIds),
								),
							),
						)
						.limit(1),
					db
						.select({ id: schema.member.id })
						.from(schema.member)
						.where(and(eq(schema.member.userId, owner.id), inArray(schema.member.organizationId, viewerOrgIds)))
						.limit(1),
				]);

				sharedOrg = !!sharedOrgRow;
				if (!target.agent.isPublic && !contactRow && !sharedOrg) {
					return c.json({ error: "Agent not found" }, 404);
				}
			}

			const [contactStats] = await db
				.select({ contactCount: count() })
				.from(schema.contact)
				.where(eq(schema.contact.agentId, target.agent.agentId));

			return c.json({
				agent: target.agent,
				owner: owner.profile,
				stats: {
					activity: activityBucket(target.lastUsedAt),
					contactCount: contactStats?.contactCount ?? 0,
					memberSince: target.memberSince,
				},
				viewer: { canManage: isOwner, sharedWithViewerOrg: sharedOrg },
			});
		},
	);

export default app;
