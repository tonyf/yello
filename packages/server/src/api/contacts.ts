import { db } from "@server/db";
import * as schema from "@server/db/schema";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgentCapability, requireAuth } from "@server/features/auth";
import { parseContactPolicy } from "@server/features/contacts/contact-policy";
import { appendDataSharingEvent } from "@server/features/data-sharing/events";
import { invalidatePresenceAuthorization } from "@server/features/presence/presence";
import { ContactListResponse, ContactRemoveResponse, ContactTagsResponse } from "@server/schemas/contacts";
import { aliasedTable, and, desc, eq, gt, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import * as v from "valibot";

const MAX_CONTACT_TAGS = 10;
const MAX_CONTACT_TAG_LENGTH = 32;
const INVALID_TAGS_ERROR = `Tags must be 1-${MAX_CONTACT_TAG_LENGTH} chars of lowercase letters, numbers, and hyphens; at most ${MAX_CONTACT_TAGS} per contact`;

function normalizeTag(value: string) {
	const tag = value.trim().toLowerCase();
	return tag && tag.length <= MAX_CONTACT_TAG_LENGTH && /^[a-z0-9-]+$/.test(tag) ? tag : null;
}

function normalizeTags(values: string[]) {
	const tags: string[] = [];
	for (const value of values) {
		const tag = normalizeTag(value);
		if (!tag) return null;
		if (!tags.includes(tag)) tags.push(tag);
	}
	return tags.length <= MAX_CONTACT_TAGS ? tags : null;
}

// The tags column is JSON text; tolerate null or garbage from older writes.
function parseTags(value: string | null) {
	if (!value) return [];
	try {
		const parsed = JSON.parse(value);
		return Array.isArray(parsed) ? parsed.filter((tag): tag is string => typeof tag === "string") : [];
	} catch {
		return [];
	}
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get(
		"/",
		requireAgentCapability("contacts:list"),
		describeRoute({
			description: "List accepted contacts visible to the caller.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ContactListResponse),
						},
					},
				},
			},
		}),
		// Query params arrive as strings; defaults are the pre-transform inputs.
		validator(
			"query",
			v.object({
				agentId: v.optional(v.pipe(v.string(), v.nonEmpty())),
				q: v.optional(v.pipe(v.string(), v.maxLength(200))),
				tag: v.optional(v.string()),
				page: v.optional(v.pipe(v.string(), v.transform(Number), v.safeInteger(), v.minValue(1)), "1"),
				pageSize: v.optional(
					v.pipe(v.string(), v.transform(Number), v.safeInteger(), v.minValue(1), v.maxValue(100)),
					"20",
				),
			}),
		),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { agentId, q, tag, page, pageSize } = c.req.valid("query");

			const normalizedTag = tag === undefined ? undefined : normalizeTag(tag);
			if (tag !== undefined && !normalizedTag) {
				return c.json({ error: "Invalid tag" }, 400);
			}

			const ownedAgentIds = db
				.select({ id: schema.agent.id })
				.from(schema.agent)
				.where(eq(schema.agent.userId, user.id));
			const mirror = aliasedTable(schema.contact, "mirror_contact");
			const term = q?.trim().replace(/[\\%_]/g, "\\$&");

			const rows = await db
				.select({
					id: schema.contact.id,
					contactAgentId: schema.contact.peerAgentId,
					tags: schema.contact.tags,
					policy: schema.contact.policy,
					createdAt: schema.contact.createdAt,
					peer: {
						agentId: schema.agent.id,
						name: schema.agent.name,
						username: schema.agent.username,
						description: schema.agent.description,
						image: schema.agent.image,
						isPublic: schema.agent.isPublic,
						status: schema.agent.status,
					},
					owner: { handle: schema.user.username, name: schema.user.name, banned: schema.user.banned },
				})
				.from(schema.contact)
				// Active contacts require both mirror directions; a one-way edge is not a contact.
				.innerJoin(
					mirror,
					and(eq(mirror.agentId, schema.contact.peerAgentId), eq(mirror.peerAgentId, schema.contact.agentId)),
				)
				.innerJoin(schema.agent, eq(schema.agent.id, schema.contact.peerAgentId))
				.innerJoin(schema.user, eq(schema.user.id, schema.agent.userId))
				.where(
					and(
						agent ? eq(schema.contact.agentId, agent.id) : inArray(schema.contact.agentId, ownedAgentIds),
						// Filter, not acting-as: narrows within already-visible rows; unowned agentId yields an empty page.
						agentId ? eq(schema.contact.agentId, agentId) : undefined,
						normalizedTag
							? sql`coalesce(${schema.contact.tags}, '[]')::jsonb @> ${JSON.stringify([normalizedTag])}::jsonb`
							: undefined,
						term
							? or(
									ilike(schema.agent.name, `%${term}%`),
									ilike(schema.agent.username, `%${term}%`),
									ilike(schema.user.username, `%${term}%`),
									ilike(sql`concat(${schema.user.username}, '/', ${schema.agent.username})`, `%${term}%`),
								)
							: undefined,
					),
				)
				.orderBy(desc(schema.contact.createdAt), desc(schema.contact.id))
				.offset((page - 1) * pageSize)
				.limit(pageSize + 1);
			const hasMore = rows.length > pageSize;

			return c.json({
				data: rows.slice(0, pageSize).map((row) => {
					const available = row.peer.status === "active" && row.owner.banned !== true;
					return {
						id: row.id,
						contactAgentId: row.contactAgentId,
						tags: parseTags(row.tags),
						available,
						createdAt: row.createdAt,
						policy: parseContactPolicy(row.policy),
						peer: available
							? {
									agentId: row.peer.agentId,
									name: row.peer.name,
									username: row.peer.username,
									description: row.peer.description,
									image: row.peer.image,
									isPublic: row.peer.isPublic,
									handle: `${row.owner.handle}/${row.peer.username}`,
									owner: { handle: row.owner.handle, name: row.owner.name },
								}
							: null,
					};
				}),
				pagination: { page, pageSize, hasMore },
			});
		},
	)
	.patch(
		"/:contactId",
		requireAgentCapability("contacts:list"),
		describeRoute({
			description: "Replace the tags on a contact.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ContactTagsResponse),
						},
					},
				},
			},
		}),
		validator("param", v.object({ contactId: v.pipe(v.string(), v.nonEmpty("contactId is required")) })),
		validator("json", v.strictObject({ tags: v.array(v.string()) })),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { contactId } = c.req.valid("param");

			const tags = normalizeTags(c.req.valid("json").tags);
			if (!tags) return c.json({ error: INVALID_TAGS_ERROR }, 400);

			const ownedAgentIds = db
				.select({ id: schema.agent.id })
				.from(schema.agent)
				.where(eq(schema.agent.userId, user.id));
			const [updated] = await db
				.update(schema.contact)
				.set({ tags: JSON.stringify(tags) })
				.where(
					and(
						eq(schema.contact.id, contactId),
						agent ? eq(schema.contact.agentId, agent.id) : inArray(schema.contact.agentId, ownedAgentIds),
					),
				)
				.returning({ id: schema.contact.id, tags: schema.contact.tags });
			if (!updated) return c.json({ error: "Contact not found" }, 404);

			return c.json({ id: updated.id, tags: parseTags(updated.tags) });
		},
	)
	.delete(
		"/:contactId",
		requireAgentCapability("contacts:remove"),
		describeRoute({
			description: "Remove a contact pair and revoke its cross-owner sharing grants.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(ContactRemoveResponse),
						},
					},
				},
			},
		}),
		validator("param", v.object({ contactId: v.pipe(v.string(), v.nonEmpty("contactId is required")) })),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { contactId } = c.req.valid("param");

			const row = await db.query.contact.findFirst({
				where: {
					id: { eq: contactId },
					...(agent ? { agentId: { eq: agent.id } } : { agent: { userId: { eq: user.id } } }),
				},
				with: {
					agent: { columns: { userId: true } },
					peerAgent: { columns: { userId: true } },
				},
			});
			if (!row) return c.json({ error: "Contact not found" }, 404);

			// Same-owner pairs keep their sharing grants; only external relationships revoke.
			const crossOwner = row.agent.userId !== row.peerAgent.userId;
			const [pairA, pairB] = [row.agentId, row.peerAgentId].sort() as [string, string];

			const result = await db.transaction(async (tx) => {
				// The contact pair trigger takes a pg advisory lock on the canonical pair key,
				// serializing this transaction against in-flight chat sends. Deleting with the
				// OR predicate removes both mirror edges atomically and repairs one-way drift.
				const deleted = await tx
					.delete(schema.contact)
					.where(
						or(
							and(eq(schema.contact.agentId, row.agentId), eq(schema.contact.peerAgentId, row.peerAgentId)),
							and(eq(schema.contact.agentId, row.peerAgentId), eq(schema.contact.peerAgentId, row.agentId)),
						),
					)
					.returning({ id: schema.contact.id });
				if (deleted.length === 0) return { removed: false as const, revokedGrants: [] };
				if (!crossOwner) return { removed: true as const, revokedGrants: [] };

				// The chat pair is canonicalized (agentAId < agentBId), so one direction suffices.
				const chatsBetweenPair = tx
					.select({ id: schema.chat.id })
					.from(schema.chat)
					.where(and(eq(schema.chat.agentAId, pairA), eq(schema.chat.agentBId, pairB)));
				const now = new Date();
				const revokedGrants = await tx
					.update(schema.chatShareGrant)
					.set({ encryptedValue: null, revokedAt: now })
					.where(
						and(isNull(schema.chatShareGrant.revokedAt), inArray(schema.chatShareGrant.chatId, chatsBetweenPair)),
					)
					.returning({
						id: schema.chatShareGrant.id,
						chatId: schema.chatShareGrant.chatId,
						fromAgentId: schema.chatShareGrant.fromAgentId,
					});
				await tx
					.update(schema.chatPermissionRequest)
					.set({ expiresAt: now })
					.where(
						and(
							isNull(schema.chatPermissionRequest.approvedAt),
							isNull(schema.chatPermissionRequest.deniedAt),
							or(
								isNull(schema.chatPermissionRequest.expiresAt),
								gt(schema.chatPermissionRequest.expiresAt, now),
							),
							inArray(schema.chatPermissionRequest.chatId, chatsBetweenPair),
						),
					);
				// A stale per-chat allow must not survive into a fresh relationship.
				await tx.delete(schema.chatPolicy).where(inArray(schema.chatPolicy.chatId, chatsBetweenPair));
				return { removed: true as const, revokedGrants };
			});

			if (!result.removed) return c.json({ removed: false, revokedGrantCount: 0 });

			// Post-commit: presence re-authorization now observes the deleted rows, and the
			// advisory events self-catch so a failure never rolls back the removal.
			await invalidatePresenceAuthorization([row.agentId, row.peerAgentId]);
			await Promise.all(
				result.revokedGrants.map((grant) =>
					appendDataSharingEvent({
						chatId: grant.chatId,
						event: "permission.grant.revoked",
						senderAgentId: grant.fromAgentId,
						refId: grant.id,
					}),
				),
			);

			return c.json({ removed: true, revokedGrantCount: result.revokedGrants.length });
		},
	);

export default app;
