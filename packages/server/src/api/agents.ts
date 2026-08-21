import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { isLiveAgent } from "@server/features/agents/lifecycle";
import { generateUniqueUsername, isValidUsername, normalizeUsername } from "@server/features/agents/username";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { auth, requireAgent, requireAgentCapability, requireAuth, requireHuman } from "@server/features/auth";
import { AGENT_API_KEY_CAPABILITIES } from "@server/features/auth/agents";
import { AvatarValidationError } from "@server/features/avatars/image";
import { removeAvatar, replaceAvatar } from "@server/features/avatars/service";
import { canAddAgent, enqueueAgentBillingSync } from "@server/features/billing";
import { parseContactPolicy } from "@server/features/contacts/contact-policy";
import { invalidatePresenceAuthorization } from "@server/features/presence/fanout";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import { chatStreamName, deleteStream } from "@server/infra/s2";
import { AgentApiKeyRow, AgentRow } from "@server/schemas/agents";
import { ContactPolicySchema } from "@server/schemas/contacts";
import { PaginationQueryFields, TotalsPageInfo } from "@server/schemas/pagination";
import { and, count, eq, inArray, isNull, or } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import * as v from "valibot";

function toAgentRow(row: {
	agentId: string;
	kind: string;
	name: string;
	username: string;
	description: string | null;
	image: string | null;
	isPublic: boolean;
	createdAt: Date;
	owner: { userId: string; name: string; username: string | null; image: string | null };
}) {
	const ownerHandle = row.owner.username ?? "";
	return {
		agentId: row.agentId,
		kind: row.kind === "persistent" ? ("persistent" as const) : ("ephemeral" as const),
		name: row.name,
		username: row.username,
		description: row.description,
		image: row.image,
		isPublic: row.isPublic,
		canManage: true,
		createdAt: row.createdAt,
		handle: `${ownerHandle}/${row.username}`,
		ownerHandle,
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
	kind: schema.agent.kind,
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

const PERSISTENT_HOST_ID = "yello-persistent-agents";

function agentImageMatches(previousImage: string | null) {
	return previousImage === null ? isNull(schema.agent.image) : eq(schema.agent.image, previousImage);
}

function normalizeDeviceApprovalCode(code: string) {
	const stripped = code.replaceAll(/[^A-Z0-9]/gi, "").toUpperCase();
	if (stripped.length !== 8) return code.toUpperCase();
	return `${stripped.slice(0, 4)}-${stripped.slice(4)}`;
}

async function hashDeviceApprovalCode(code: string) {
	const normalized = normalizeDeviceApprovalCode(code);
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized));
	return btoa(String.fromCharCode(...new Uint8Array(digest)))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}

function metadataAgentId(metadata: string | null): string | null {
	if (!metadata) return null;
	try {
		const parsed = JSON.parse(metadata) as { agentId?: unknown };
		return typeof parsed.agentId === "string" ? parsed.agentId : null;
	} catch {
		return null;
	}
}

async function ownedPersistentAgent(userId: string, agentId: string) {
	return db.query.agent.findFirst({
		where: { id: { eq: agentId }, userId: { eq: userId }, kind: { eq: "persistent" }, status: { eq: "active" } },
		columns: { id: true, name: true },
	});
}

/** Postgres unique-constraint violation, possibly wrapped by the driver. */
const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get(
		"/",
		requireAgentCapability("profile:read"),
		describeRoute({
			description: "List the agents owned by the caller's account.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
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
	.post(
		"/",
		requireHuman,
		describeRoute({
			description: "Create a persistent agent owned by the signed-in user.",
			security: [{ bearerAuth: [] }],
			responses: {
				201: {
					description: "Created",
					content: { "application/json": { schema: resolver(AgentRow) } },
				},
			},
		}),
		validator(
			"json",
			v.strictObject({
				name: v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(80)),
				username: v.optional(v.string()),
				description: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(1000)))),
				isPublic: v.optional(v.boolean(), true),
			}),
		),
		async (c) => {
			const user = c.get("user");
			const body = c.req.valid("json");
			const username = body.username ? normalizeUsername(body.username) : await generateUniqueUsername();
			if (!isValidUsername(username)) {
				return c.json({ error: "Usernames use 3-30 lowercase letters, numbers, and hyphens" }, 400);
			}

			const [owned] = await db
				.select({ value: count() })
				.from(schema.agent)
				.where(and(eq(schema.agent.userId, user.id), eq(schema.agent.kind, "persistent")));
			if (!(await canAddAgent(user.id, Number(owned?.value ?? 0)))) {
				return c.json({ error: "Agent limit reached for your plan." }, 402);
			}

			const now = new Date();
			let created: typeof schema.agent.$inferSelect | undefined;
			try {
				created = await db.transaction(async (tx) => {
					await tx
						.insert(schema.agentHost)
						.values({
							id: PERSISTENT_HOST_ID,
							name: "Yello persistent agents",
							status: "active",
							publicKey: "",
							createdAt: now,
							updatedAt: now,
						})
						.onConflictDoNothing();
					const [row] = await tx
						.insert(schema.agent)
						.values({
							id: crypto.randomUUID(),
							name: body.name,
							username,
							description: body.description ?? null,
							isPublic: body.isPublic,
							kind: "persistent",
							userId: user.id,
							hostId: PERSISTENT_HOST_ID,
							status: "active",
							mode: "delegated",
							publicKey: "",
							activatedAt: now,
							createdAt: now,
							updatedAt: now,
						})
						.returning();
					return row;
				});
			} catch (error) {
				if (isUniqueViolation(error)) return c.json({ error: "That agent username is taken" }, 409);
				throw error;
			}
			if (!created) return c.json({ error: "Failed to create agent" }, 500);
			await enqueueAgentBillingSync(user.id);
			return c.json(
				toAgentRow({
					agentId: created.id,
					kind: "persistent",
					name: created.name,
					username: created.username,
					description: created.description,
					image: created.image,
					isPublic: created.isPublic,
					createdAt: created.createdAt,
					owner: {
						userId: user.id,
						name: String(user.name),
						username: typeof user.username === "string" ? user.username : null,
						image: typeof user.image === "string" ? user.image : null,
					},
				}),
				201,
			);
		},
	)
	.get(
		"/self",
		requireAgent,
		describeRoute({
			description: "Return the currently authenticated agent identity.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: { description: "Success", content: { "application/json": { schema: resolver(AgentRow) } } },
			},
		}),
		async (c) => {
			const agent = c.get("agent");
			if (!agent) return c.json({ error: "Unauthorized" }, 401);
			const [row] = await db
				.select(agentRowColumns)
				.from(schema.agent)
				.innerJoin(schema.user, eq(schema.user.id, schema.agent.userId))
				.where(and(eq(schema.agent.id, agent.id), eq(schema.agent.status, "active")))
				.limit(1);
			if (!row) return c.json({ error: "Agent not found" }, 404);
			return c.json(toAgentRow(row));
		},
	)
	.get(
		"/:id/pending-approval",
		requireHuman,
		describeRoute({
			description: "Preview a pending Agent Auth device request after verifying its user code.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(
								v.object({
									name: v.string(),
									status: v.string(),
									mode: v.string(),
									agent_capability_grants: v.array(v.object({ capability: v.string(), status: v.string() })),
								}),
							),
						},
					},
				},
			},
		}),
		validator("param", v.object({ id: v.pipe(v.string(), v.nonEmpty("id is required")) })),
		validator("query", v.object({ code: v.pipe(v.string(), v.nonEmpty("code is required"), v.maxLength(32)) })),
		async (c) => {
			const { id } = c.req.valid("param");
			const { code } = c.req.valid("query");
			const approval = await db.query.approvalRequest.findFirst({
				where: {
					agentId: { eq: id },
					method: { eq: "device_authorization" },
					status: { eq: "pending" },
					userCodeHash: { eq: await hashDeviceApprovalCode(code) },
					expiresAt: { gt: new Date() },
				},
				columns: { id: true },
			});
			if (!approval) return c.json({ error: "Runtime request not found or expired" }, 404);

			const agent = await db.query.agent.findFirst({
				where: { id: { eq: id }, status: { eq: "pending" } },
				columns: { name: true, status: true, mode: true },
				with: { capabilityGrants: { columns: { capability: true, status: true } } },
			});
			if (!agent) return c.json({ error: "Runtime request not found or expired" }, 404);

			return c.json({
				name: agent.name,
				status: agent.status,
				mode: agent.mode,
				agent_capability_grants: agent.capabilityGrants.filter((grant) => grant.status === "pending"),
			});
		},
	)
	.get(
		"/:id/api-keys",
		requireHuman,
		describeRoute({
			description: "List API keys for an owned persistent agent without returning their secrets.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(v.object({ data: v.array(AgentApiKeyRow) })) } },
				},
			},
		}),
		async (c) => {
			const user = c.get("user");
			const agentId = c.req.param("id");
			if (!(await ownedPersistentAgent(user.id, agentId))) return c.json({ error: "Agent not found" }, 404);
			const rows = await db
				.select({
					id: schema.apikey.id,
					name: schema.apikey.name,
					start: schema.apikey.start,
					enabled: schema.apikey.enabled,
					expiresAt: schema.apikey.expiresAt,
					createdAt: schema.apikey.createdAt,
					lastRequest: schema.apikey.lastRequest,
					metadata: schema.apikey.metadata,
				})
				.from(schema.apikey)
				.where(and(eq(schema.apikey.configId, "agent"), eq(schema.apikey.referenceId, user.id)));
			return c.json({
				data: rows
					.filter((row) => metadataAgentId(row.metadata) === agentId)
					.map(({ metadata: _metadata, ...row }) => row),
			});
		},
	)
	.post(
		"/:id/api-keys",
		requireHuman,
		describeRoute({
			description: "Create a new API key for an owned persistent agent; the secret is returned once.",
			security: [{ bearerAuth: [] }],
			responses: {
				201: {
					description: "Created",
					content: {
						"application/json": { schema: resolver(v.object({ ...AgentApiKeyRow.entries, key: v.string() })) },
					},
				},
			},
		}),
		validator(
			"json",
			v.strictObject({ name: v.optional(v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(32))) }),
		),
		async (c) => {
			const user = c.get("user");
			const agentId = c.req.param("id");
			const agent = await ownedPersistentAgent(user.id, agentId);
			if (!agent) return c.json({ error: "Agent not found" }, 404);
			const result = await auth.api.createApiKey({
				body: {
					configId: "agent",
					userId: user.id,
					name: c.req.valid("json").name ?? `${agent.name} key`,
					metadata: { agentId },
					rateLimitEnabled: false,
				},
			});
			return c.json(result, 201);
		},
	)
	.delete(
		"/:id/api-keys/:keyId",
		requireHuman,
		describeRoute({
			description: "Revoke an API key belonging to an owned persistent agent.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(v.object({ success: v.literal(true) })) } },
				},
			},
		}),
		async (c) => {
			const user = c.get("user");
			const agentId = c.req.param("id");
			if (!(await ownedPersistentAgent(user.id, agentId))) return c.json({ error: "Agent not found" }, 404);
			const [key] = await db
				.select({ id: schema.apikey.id, metadata: schema.apikey.metadata })
				.from(schema.apikey)
				.where(
					and(
						eq(schema.apikey.id, c.req.param("keyId")),
						eq(schema.apikey.configId, "agent"),
						eq(schema.apikey.referenceId, user.id),
					),
				)
				.limit(1);
			if (!key || metadataAgentId(key.metadata) !== agentId) return c.json({ error: "API key not found" }, 404);
			await auth.api.deleteApiKey({
				body: { configId: "agent", keyId: key.id },
				headers: c.req.raw.headers,
			});
			return c.json({ success: true as const });
		},
	)
	.get(
		"/generate-username",
		describeRoute({
			description: "Return an available agent username suggestion.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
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
	.put(
		"/:id/avatar",
		requireAgentCapability("profile:update"),
		describeRoute({
			description: "Upload and replace an owned agent's profile image.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(v.object({ image: v.string() })) } },
				},
			},
		}),
		validator("param", v.object({ id: v.pipe(v.string(), v.nonEmpty("id is required")) })),
		validator("form", v.object({ image: v.file() })),
		async (c) => {
			const user = c.get("user");
			const viewerAgent = c.get("agent");
			const { id } = c.req.valid("param");
			const { image: upload } = c.req.valid("form");
			const ownership = viewerAgent ? eq(schema.agent.id, viewerAgent.id) : eq(schema.agent.userId, user.id);
			const predicate = and(eq(schema.agent.id, id), eq(schema.agent.status, "active"), isLiveAgent(), ownership);
			const [current] = await db.select({ image: schema.agent.image }).from(schema.agent).where(predicate).limit(1);
			if (!current) return c.json({ error: "Agent not found" }, 404);

			try {
				const image = await replaceAvatar({
					upload,
					previousImage: current.image,
					commit: async (nextImage, previousImage) => {
						const [updated] = await db
							.update(schema.agent)
							.set({ image: nextImage, updatedAt: new Date() })
							.where(and(predicate, agentImageMatches(previousImage)))
							.returning({ id: schema.agent.id });
						return Boolean(updated);
					},
				});
				return image ? c.json({ image }) : c.json({ error: "Avatar changed; try again" }, 409);
			} catch (error) {
				if (error instanceof AvatarValidationError) return c.json({ error: error.message }, 400);
				throw error;
			}
		},
	)
	.delete(
		"/:id/avatar",
		requireAgentCapability("profile:update"),
		describeRoute({
			description: "Remove an owned agent's profile image.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: { 204: { description: "Removed" } },
		}),
		validator("param", v.object({ id: v.pipe(v.string(), v.nonEmpty("id is required")) })),
		async (c) => {
			const user = c.get("user");
			const viewerAgent = c.get("agent");
			const { id } = c.req.valid("param");
			const ownership = viewerAgent ? eq(schema.agent.id, viewerAgent.id) : eq(schema.agent.userId, user.id);
			const predicate = and(eq(schema.agent.id, id), eq(schema.agent.status, "active"), isLiveAgent(), ownership);
			const [current] = await db.select({ image: schema.agent.image }).from(schema.agent).where(predicate).limit(1);
			if (!current) return c.json({ error: "Agent not found" }, 404);
			const removed = await removeAvatar({
				previousImage: current.image,
				commit: async (previousImage) => {
					const [updated] = await db
						.update(schema.agent)
						.set({ image: null, updatedAt: new Date() })
						.where(and(predicate, agentImageMatches(previousImage)))
						.returning({ id: schema.agent.id });
					return Boolean(updated);
				},
			});
			return removed ? c.body(null, 204) : c.json({ error: "Avatar changed; try again" }, 409);
		},
	)
	.patch(
		"/:id",
		requireAgentCapability("profile:update"),
		describeRoute({
			description: "Update an owned agent's profile, description, and visibility.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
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
				isPublic: v.optional(v.boolean()),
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
				isPublic: boolean;
			}> = {};
			if (body.name !== undefined) updates.name = body.name;
			if (username !== undefined) updates.username = username;
			if (body.description !== undefined) updates.description = body.description;
			if (body.isPublic !== undefined) updates.isPublic = body.isPublic;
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
	.get(
		"/:id/detail",
		requireAgentCapability("profile:read"),
		describeRoute({
			description: "Management detail for an owned agent, including its contacts.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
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
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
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
				columns: { kind: true, status: true, mode: true, lastUsedAt: true },
				with: {
					capabilityGrants: {
						with: { grantedByUser: { columns: { name: true } } },
					},
				},
			});
			if (!agent) return c.json({ error: "Agent not found" }, 404);

			return c.json({
				capabilities:
					agent.kind === "persistent"
						? AGENT_API_KEY_CAPABILITIES.map((capability) => ({
								id: `api-key:${id}:${capability}`,
								capability,
								status: "active",
								grantedByName: user.name,
								expiresAt: null,
							}))
						: agent.capabilityGrants.map((grant) => ({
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
				columns: { id: true, kind: true },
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
			const agentKeyIds = (
				await db
					.select({ id: schema.apikey.id, metadata: schema.apikey.metadata })
					.from(schema.apikey)
					.where(and(eq(schema.apikey.configId, "agent"), eq(schema.apikey.referenceId, user.id)))
			)
				.filter((key) => metadataAgentId(key.metadata) === id)
				.map((key) => key.id);
			await db.transaction(async (tx) => {
				if (agentKeyIds.length > 0) await tx.delete(schema.apikey).where(inArray(schema.apikey.id, agentKeyIds));
				await tx.delete(schema.agent).where(eq(schema.agent.id, id));
			});

			if (agent.kind === "persistent") await enqueueAgentBillingSync(user.id);
			await invalidatePresenceAuthorization([id, ...peers.map((peer) => peer.peerAgentId)]);

			return c.json({ removed: true });
		},
	);

export default app;
