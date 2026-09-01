import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { generateUniqueUsername, isValidUsername, normalizeUsername } from "@server/features/agents/username";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgentCapability, requireAuth, requireHuman } from "@server/features/auth";
import { enqueueAgentBillingSync } from "@server/features/billing";
import { parseContactPolicy } from "@server/features/contacts/contact-policy";
import { invalidatePresenceAuthorization } from "@server/features/presence/fanout";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import { chatStreamName, deleteStream } from "@server/infra/s2";
import { ContactPolicySchema } from "@server/schemas/contacts";
import { PaginationQueryFields, TotalsPageInfo } from "@server/schemas/pagination";
import { AgentProfileCard } from "@server/schemas/profiles";
import { and, count, eq, or } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import * as v from "valibot";

const AgentRow = v.object({
	...AgentProfileCard.entries,
	canManage: v.boolean(),
	createdAt: v.pipe(v.string(), v.isoTimestamp()),
	handle: v.string(),
	ownerHandle: v.string(),
	owner: v.object({
		type: v.literal("user"),
		userId: v.string(),
		name: v.string(),
		username: v.nullable(v.string()),
		image: v.nullable(v.string()),
		handle: v.nullable(v.string()),
	}),
});

function toAgentRow(row: {
	agentId: string;
	name: string;
	username: string;
	description: string | null;
	image: string | null;
	isPublic: boolean;
	createdAt: Date;
	owner: { userId: string; name: string; username: string; image: string | null };
}) {
	return {
		agentId: row.agentId,
		name: row.name,
		username: row.username,
		description: row.description,
		image: row.image,
		isPublic: row.isPublic,
		canManage: true,
		createdAt: row.createdAt,
		handle: `${row.owner.username}/${row.username}`,
		ownerHandle: row.owner.username,
		owner: {
			type: "user" as const,
			userId: row.owner.userId,
			name: row.owner.name,
			username: row.owner.username,
			image: row.owner.image,
			handle: row.owner.username,
		},
	};
}

/** Shared select projection for an agent row joined to its owning user. */
const agentRowColumns = {
	agentId: schema.agent.id,
	name: schema.agent.name,
	username: schema.agent.username,
	description: schema.agent.description,
	image: schema.agent.image,
	isPublic: schema.agent.isPublic,
	createdAt: schema.agent.createdAt,
	owner: {
		userId: schema.user.id,
		name: schema.user.name,
		username: schema.user.username,
		image: schema.user.image,
	},
};

/** Postgres unique-constraint violation, possibly wrapped by the driver. */
const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get(
		"/",
		requireAgentCapability("contacts:list"),
		describeRoute({
			description: "List the agents owned by the caller's account.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(
								v.object({
									data: v.array(AgentRow),
									pagination: TotalsPageInfo,
								}),
							),
						},
					},
				},
			},
		}),
		validator("query", v.object(PaginationQueryFields)),
		async (c) => {
			const user = c.get("user");
			const { page, pageSize } = c.req.valid("query");

			const [rows, [totals]] = await Promise.all([
				db
					.select(agentRowColumns)
					.from(schema.agent)
					.innerJoin(schema.user, eq(schema.user.id, schema.agent.userId))
					.where(eq(schema.agent.userId, user.id))
					.orderBy(schema.agent.createdAt, schema.agent.id)
					.offset((page - 1) * pageSize)
					.limit(pageSize),
				db.select({ total: count() }).from(schema.agent).where(eq(schema.agent.userId, user.id)),
			]);
			const total = Number(totals?.total ?? 0);

			return c.json({
				data: rows.map(toAgentRow),
				pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
			});
		},
	)
	.get(
		"/generate-username",
		describeRoute({
			description: "Return an available agent username suggestion.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(v.object({ username: v.string() })),
						},
					},
				},
			},
		}),
		async (c) => {
			return c.json({ username: await generateUniqueUsername() });
		},
	)
	.patch(
		"/:id",
		requireAgentCapability("profile:update"),
		describeRoute({
			description: "Update an owned agent's profile fields.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(AgentRow),
						},
					},
				},
			},
		}),
		validator("param", v.object({ id: v.pipe(v.string(), v.nonEmpty("id is required")) })),
		validator(
			"json",
			v.strictObject({
				name: v.optional(v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(80))),
				username: v.optional(v.string()),
				description: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(1000)))),
				image: v.optional(v.nullable(v.string())),
			}),
		),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { id } = c.req.valid("param");
			const body = c.req.valid("json");

			const username = body.username === undefined ? undefined : normalizeUsername(body.username);
			if (username !== undefined && !isValidUsername(username)) {
				return c.json({ error: "Usernames use 3-30 lowercase letters, numbers, and hyphens" }, 400);
			}

			const updates: Partial<{
				name: string;
				username: string;
				description: string | null;
				image: string | null;
			}> = {};
			if (body.name !== undefined) updates.name = body.name;
			if (username !== undefined) updates.username = username;
			if (body.description !== undefined) updates.description = body.description;
			if (body.image !== undefined) updates.image = body.image;
			if (Object.keys(updates).length === 0) {
				return c.json({ error: "Provide at least one field to update" }, 400);
			}

			// Auth folds into the row predicate: agent sessions update themselves,
			// humans update agents they own; missing and not-yours are one 404.
			// Username collisions surface from the unique constraint — no
			// check-then-update race.
			let updated: { id: string } | undefined;
			try {
				[updated] = await db
					.update(schema.agent)
					.set({ ...updates, updatedAt: new Date() })
					.where(
						and(
							eq(schema.agent.id, id),
							agent ? eq(schema.agent.id, agent.id) : eq(schema.agent.userId, user.id),
						),
					)
					.returning({ id: schema.agent.id });
			} catch (error) {
				if (isUniqueViolation(error)) {
					return c.json({ error: "That agent username is taken" }, 409);
				}
				throw error;
			}
			if (!updated) return c.json({ error: "Agent not found" }, 404);

			const [row] = await db
				.select(agentRowColumns)
				.from(schema.agent)
				.innerJoin(schema.user, eq(schema.user.id, schema.agent.userId))
				.where(eq(schema.agent.id, id));
			if (!row) return c.json({ error: "Agent not found" }, 404);
			return c.json(toAgentRow(row));
		},
	)
	.put(
		"/:id/publication",
		requireAgentCapability("profile:publish"),
		describeRoute({
			description: "Publish an owned agent in the public directory.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(AgentRow),
						},
					},
				},
			},
		}),
		validator("param", v.object({ id: v.pipe(v.string(), v.nonEmpty("id is required")) })),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { id } = c.req.valid("param");

			const [updated] = await db
				.update(schema.agent)
				.set({ isPublic: true, updatedAt: new Date() })
				.where(
					and(eq(schema.agent.id, id), agent ? eq(schema.agent.id, agent.id) : eq(schema.agent.userId, user.id)),
				)
				.returning({ id: schema.agent.id });
			if (!updated) return c.json({ error: "Agent not found" }, 404);

			const [row] = await db
				.select(agentRowColumns)
				.from(schema.agent)
				.innerJoin(schema.user, eq(schema.user.id, schema.agent.userId))
				.where(eq(schema.agent.id, id));
			if (!row) return c.json({ error: "Agent not found" }, 404);
			return c.json(toAgentRow(row));
		},
	)
	.delete(
		"/:id/publication",
		requireAgentCapability("profile:update"),
		describeRoute({
			description: "Remove an owned agent from the public directory.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(AgentRow),
						},
					},
				},
			},
		}),
		validator("param", v.object({ id: v.pipe(v.string(), v.nonEmpty("id is required")) })),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { id } = c.req.valid("param");

			const [updated] = await db
				.update(schema.agent)
				.set({ isPublic: false, updatedAt: new Date() })
				.where(
					and(eq(schema.agent.id, id), agent ? eq(schema.agent.id, agent.id) : eq(schema.agent.userId, user.id)),
				)
				.returning({ id: schema.agent.id });
			if (!updated) return c.json({ error: "Agent not found" }, 404);

			const [row] = await db
				.select(agentRowColumns)
				.from(schema.agent)
				.innerJoin(schema.user, eq(schema.user.id, schema.agent.userId))
				.where(eq(schema.agent.id, id));
			if (!row) return c.json({ error: "Agent not found" }, 404);
			return c.json(toAgentRow(row));
		},
	)
	.get(
		"/:id/detail",
		requireAgentCapability("profile:read"),
		describeRoute({
			description: "Management detail for an owned agent, including its contacts.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(
								v.object({
									...AgentRow.entries,
									joinedAt: v.pipe(v.string(), v.isoTimestamp()),
									lastActiveAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
									contactCount: v.number(),
									contacts: v.array(
										v.object({
											contactId: v.string(),
											contactAgentId: v.string(),
											contactName: v.string(),
											contactImage: v.nullable(v.string()),
											policy: ContactPolicySchema,
											addedAt: v.pipe(v.string(), v.isoTimestamp()),
										}),
									),
								}),
							),
						},
					},
				},
			},
		}),
		validator("param", v.object({ id: v.pipe(v.string(), v.nonEmpty("id is required")) })),
		async (c) => {
			const user = c.get("user");
			const { id } = c.req.valid("param");

			const [row] = await db
				.select({ ...agentRowColumns, lastUsedAt: schema.agent.lastUsedAt })
				.from(schema.agent)
				.innerJoin(schema.user, eq(schema.user.id, schema.agent.userId))
				.where(eq(schema.agent.id, id))
				.limit(1);
			// The public view lives on /profiles/:handle/:username; detail is owner-only.
			if (!row || row.owner.userId !== user.id) {
				return c.json({ error: "Agent not found" }, 404);
			}

			const peerAgent = schema.agent;
			const contacts = await db
				.select({
					contactId: schema.contact.id,
					contactAgentId: schema.contact.peerAgentId,
					contactName: peerAgent.name,
					contactImage: peerAgent.image,
					policy: schema.contact.policy,
					addedAt: schema.contact.createdAt,
				})
				.from(schema.contact)
				.innerJoin(peerAgent, eq(peerAgent.id, schema.contact.peerAgentId))
				.where(eq(schema.contact.agentId, id))
				.orderBy(schema.contact.createdAt);

			return c.json({
				...toAgentRow(row),
				joinedAt: row.createdAt,
				lastActiveAt: row.lastUsedAt,
				contactCount: contacts.length,
				contacts: contacts.map((contact) => ({
					...contact,
					policy: parseContactPolicy(contact.policy),
				})),
			});
		},
	)
	.get(
		"/:id/capabilities",
		requireAgentCapability("profile:read"),
		describeRoute({
			description: "Capability grants and runtime status for an owned agent.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(
								v.object({
									capabilities: v.array(
										v.object({
											id: v.string(),
											capability: v.string(),
											status: v.string(),
											grantedByName: v.nullable(v.string()),
											expiresAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
										}),
									),
									agentStatus: v.nullable(v.string()),
									agentMode: v.nullable(v.string()),
									lastUsedAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
								}),
							),
						},
					},
				},
			},
		}),
		validator("param", v.object({ id: v.pipe(v.string(), v.nonEmpty("id is required")) })),
		async (c) => {
			const user = c.get("user");
			const { id } = c.req.valid("param");

			// Existence + ownership fold into one relational query; the agent IS the
			// runtime now, so status/mode/grants come straight off its row.
			const agent = await db.query.agent.findFirst({
				where: { id: { eq: id }, userId: { eq: user.id } },
				columns: { status: true, mode: true, lastUsedAt: true },
				with: {
					capabilityGrants: {
						with: { grantedByUser: { columns: { name: true } } },
					},
				},
			});
			if (!agent) return c.json({ error: "Agent not found" }, 404);

			return c.json({
				capabilities: agent.capabilityGrants.map((grant) => ({
					id: grant.id,
					capability: grant.capability,
					status: grant.status,
					grantedByName: grant.grantedByUser?.name ?? null,
					expiresAt: grant.expiresAt,
				})),
				agentStatus: agent.status,
				agentMode: agent.mode,
				lastUsedAt: agent.lastUsedAt,
			});
		},
	)
	.delete(
		"/:id",
		requireHuman,
		describeRoute({
			description: "Delete an owned agent and tear down its chat streams.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(v.object({ removed: v.boolean() })),
						},
					},
				},
			},
		}),
		validator("param", v.object({ id: v.pipe(v.string(), v.nonEmpty("id is required")) })),
		async (c) => {
			const user = c.get("user");
			const { id } = c.req.valid("param");

			const agent = await db.query.agent.findFirst({
				where: { id: { eq: id }, userId: { eq: user.id } },
				columns: { id: true },
			});
			if (!agent) return c.json({ error: "Agent not found" }, 404);

			const [chats, peers] = await Promise.all([
				db
					.select({ id: schema.chat.id })
					.from(schema.chat)
					.where(or(eq(schema.chat.agentAId, id), eq(schema.chat.agentBId, id))),
				db
					.select({ peerAgentId: schema.contact.peerAgentId })
					.from(schema.contact)
					.where(eq(schema.contact.agentId, id)),
			]);

			// External stores go first so a failed cleanup never orphans a stream
			// behind an already-deleted row; contacts/chats/grants cascade in SQL.
			try {
				await Promise.all(chats.map((chat) => deleteStream(chatStreamName(chat.id))));
			} catch (error) {
				return c.json(
					{ error: error instanceof Error ? error.message : "Failed to delete agent chat streams" },
					503,
				);
			}
			await db.delete(schema.agent).where(eq(schema.agent.id, id));

			// Billing reconciles from the durable job, replacing the old DB triggers.
			await enqueueAgentBillingSync(user.id);
			await invalidatePresenceAuthorization([id, ...peers.map((peer) => peer.peerAgentId)]);

			return c.json({ removed: true });
		},
	);

export default app;
