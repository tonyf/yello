import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { formatAgentHandle } from "@server/features/agents/agent-handles";
import { agentOwnershipRowsShareOwner } from "@server/features/agents/agent-ownership";
import { invalidatePresenceAuthorization } from "@server/features/presence/presence";
import { appendDataSharingEvent } from "@server/features/data-sharing/events";
import { parseContactPolicy } from "@server/features/contacts/contact-policy";
import { aliasedTable, and, desc, eq, ilike, inArray, isNull, lt, or, sql } from "drizzle-orm";

const ownerUser = aliasedTable(schema.user, "contact_owner_user");
const reciprocalContact = aliasedTable(schema.agentContact, "reciprocal_contact");
const SERVER_PROCESS_BOOT_ID = crypto.randomUUID();
const SERVER_PROCESS_STARTED_AT = new Date();

export type ContactListCursor = { createdAt: string; id: string };

export type ListAgentContactsInput = {
	agentUserId: string;
	q?: string;
	tag?: string;
	cursor?: string;
	limit?: number;
};

export const MAX_CONTACT_TAGS = 10;
export const MAX_CONTACT_TAG_LENGTH = 32;

export class InvalidContactTagsError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "InvalidContactTagsError";
	}
}

export function normalizeContactTag(value: string) {
	const tag = value.trim().toLowerCase();
	if (!tag) throw new InvalidContactTagsError("Tags must not be empty");
	if (tag.length > MAX_CONTACT_TAG_LENGTH) {
		throw new InvalidContactTagsError(`Tags must be at most ${MAX_CONTACT_TAG_LENGTH} characters each`);
	}
	if (!/^[a-z0-9-]+$/.test(tag)) {
		throw new InvalidContactTagsError("Tags may contain only lowercase letters, numbers, and hyphens");
	}
	return tag;
}

export function normalizeContactTags(values: unknown) {
	if (!Array.isArray(values)) throw new InvalidContactTagsError("Tags must be an array");
	const tags = [
		...new Set(
			values.map((value) => {
				if (typeof value !== "string") throw new InvalidContactTagsError("Each tag must be a string");
				return normalizeContactTag(value);
			}),
		),
	];
	if (tags.length > MAX_CONTACT_TAGS) {
		throw new InvalidContactTagsError(`Contacts may have at most ${MAX_CONTACT_TAGS} tags`);
	}
	return tags;
}

function parseContactTags(value: string | null | undefined) {
	if (!value) return [];
	try {
		const parsed: unknown = JSON.parse(value);
		return Array.isArray(parsed) ? parsed.filter((tag): tag is string => typeof tag === "string") : [];
	} catch {
		return [];
	}
}

type ContactListRow = {
	id: string;
	contactAgentUserId: string;
	createdAt: Date;
	policy: string | null;
	tags: string | null;
	name: string;
	username: string | null;
	image: string | null;
	banned: boolean | null;
	ownerType: "user" | "organization" | null;
	ownerUserId: string | null;
	ownerUserName: string | null;
	ownerUsername: string | null;
	ownerUserImage: string | null;
	ownerUserBanned: boolean | null;
	ownerOrgId: string | null;
	ownerOrgName: string | null;
	ownerOrgSlug: string | null;
	ownerOrgLogo: string | null;
};

function encodeCursor(cursor: ContactListCursor) {
	return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(cursor: string | undefined): ContactListCursor | null {
	if (!cursor) return null;
	try {
		const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Partial<ContactListCursor>;
		if (
			typeof parsed.createdAt !== "string" ||
			Number.isNaN(Date.parse(parsed.createdAt)) ||
			typeof parsed.id !== "string"
		) {
			throw new Error("invalid cursor");
		}
		return { createdAt: parsed.createdAt, id: parsed.id };
	} catch {
		throw new InvalidContactCursorError();
	}
}

export class InvalidContactCursorError extends Error {
	constructor() {
		super("Invalid contacts cursor");
		this.name = "InvalidContactCursorError";
	}
}

/** Relational, source-agent-scoped contact listing. Never uses the external directory index. */
export async function listAgentContacts(input: ListAgentContactsInput) {
	const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
	const cursor = decodeCursor(input.cursor);
	const query = input.q?.trim();
	const ownerHandle = sql<string | null>`case
		when ${schema.agentOwnership.ownerType} = 'user' then ${ownerUser.username}
		when ${schema.agentOwnership.ownerType} = 'organization' then ${schema.organization.slug}
		else null
	end`;
	const fullyQualifiedHandle = sql<string | null>`concat(${ownerHandle}, '/', ${schema.user.username})`;
	const where = and(
		eq(schema.agentContact.agentUserId, input.agentUserId),
		cursor
			? or(
					lt(schema.agentContact.createdAt, new Date(cursor.createdAt)),
					and(
						eq(schema.agentContact.createdAt, new Date(cursor.createdAt)),
						lt(schema.agentContact.id, cursor.id),
					),
				)
			: undefined,
		query
			? and(
					sql`coalesce(${schema.user.banned}, false) = false`,
					sql`(${schema.agentOwnership.ownerType} <> 'user' or coalesce(${ownerUser.banned}, false) = false)`,
					or(
						ilike(schema.user.name, `%${query}%`),
						ilike(schema.user.username, `%${query}%`),
						ilike(ownerHandle, `%${query}%`),
						ilike(fullyQualifiedHandle, `%${query}%`),
					),
				)
			: undefined,
		// Normalized here so every caller (REST route, CLI, Agent Auth capability
		// execution) matches the stored normalized form identically.
		input.tag
			? sql`coalesce(${schema.agentContact.tags}, '[]')::jsonb @> ${JSON.stringify([normalizeContactTag(input.tag)])}::jsonb`
			: undefined,
	);

	const rows = (await db
		.select({
			id: schema.agentContact.id,
			contactAgentUserId: schema.agentContact.contactUserId,
			createdAt: schema.agentContact.createdAt,
			policy: schema.agentContact.policy,
			tags: schema.agentContact.tags,
			name: schema.user.name,
			username: schema.user.username,
			image: schema.user.image,
			banned: schema.user.banned,
			ownerType: schema.agentOwnership.ownerType,
			ownerUserId: schema.agentOwnership.ownerUserId,
			ownerUserName: ownerUser.name,
			ownerUsername: ownerUser.username,
			ownerUserImage: ownerUser.image,
			ownerUserBanned: ownerUser.banned,
			ownerOrgId: schema.agentOwnership.ownerOrgId,
			ownerOrgName: schema.organization.name,
			ownerOrgSlug: schema.organization.slug,
			ownerOrgLogo: schema.organization.logo,
		})
		.from(schema.agentContact)
		.innerJoin(
			reciprocalContact,
			and(
				eq(reciprocalContact.agentUserId, schema.agentContact.contactUserId),
				eq(reciprocalContact.contactUserId, input.agentUserId),
			),
		)
		.innerJoin(
			schema.contactRelationship,
			and(
				eq(schema.contactRelationship.status, "active"),
				or(
					and(
						eq(schema.contactRelationship.userAId, input.agentUserId),
						eq(schema.contactRelationship.userBId, schema.agentContact.contactUserId),
					),
					and(
						eq(schema.contactRelationship.userBId, input.agentUserId),
						eq(schema.contactRelationship.userAId, schema.agentContact.contactUserId),
					),
				),
			),
		)
		.innerJoin(schema.user, eq(schema.user.id, schema.agentContact.contactUserId))
		.leftJoin(schema.agentOwnership, eq(schema.agentOwnership.agentUserId, schema.agentContact.contactUserId))
		.leftJoin(
			ownerUser,
			and(eq(schema.agentOwnership.ownerType, "user"), eq(ownerUser.id, schema.agentOwnership.ownerUserId)),
		)
		.leftJoin(
			schema.organization,
			and(
				eq(schema.agentOwnership.ownerType, "organization"),
				eq(schema.organization.id, schema.agentOwnership.ownerOrgId),
			),
		)
		.where(where)
		.orderBy(desc(schema.agentContact.createdAt), desc(schema.agentContact.id))
		.limit(limit + 1)) as ContactListRow[];

	const hasMore = rows.length > limit;
	const page = rows.slice(0, limit);
	const last = page.at(-1);
	return {
		data: page.map((row) => {
			const owner =
				row.ownerType === "user" && row.ownerUserId && row.ownerUserName && row.ownerUserBanned !== true
					? {
							type: "user" as const,
							userId: row.ownerUserId,
							name: row.ownerUserName,
							username: row.ownerUsername,
							image: row.ownerUserImage,
						}
					: row.ownerType === "organization" && row.ownerOrgId && row.ownerOrgName && row.ownerOrgSlug
						? {
								type: "organization" as const,
								organizationId: row.ownerOrgId,
								name: row.ownerOrgName,
								slug: row.ownerOrgSlug,
								logo: row.ownerOrgLogo,
							}
						: null;
			const ownerHandle = owner?.type === "user" ? owner.username : owner?.slug;
			const available = row.banned !== true && !!row.username && !!owner && !!ownerHandle;
			return {
				contactId: row.id,
				contactAgentUserId: row.contactAgentUserId,
				tags: parseContactTags(row.tags),
				available,
				peer: available
					? {
							userId: row.contactAgentUserId,
							name: row.name,
							username: row.username,
							image: row.image,
							handle: formatAgentHandle(ownerHandle, row.username),
							owner,
						}
					: null,
				createdAt: row.createdAt.toISOString(),
				outboundPolicy: parseContactPolicy(row.policy),
			};
		}),
		page: {
			cursor: hasMore && last ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id }) : null,
			hasMore,
		},
	};
}

export type UpdateAgentContactTagsInput = {
	agentUserId: string;
	contactAgentUserId: string;
	tags: string[];
};

export async function updateAgentContactTags(input: UpdateAgentContactTagsInput) {
	const [updated] = await db
		.update(schema.agentContact)
		.set({ tags: JSON.stringify(input.tags) })
		.where(
			and(
				eq(schema.agentContact.agentUserId, input.agentUserId),
				eq(schema.agentContact.contactUserId, input.contactAgentUserId),
			),
		)
		.returning({ tags: schema.agentContact.tags });
	if (!updated) return null;
	return { tags: parseContactTags(updated.tags) };
}

export type RemoveAgentContactInput = {
	agentUserId: string;
	contactAgentUserId: string;
	removedByUserId: string;
};

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

function canonicalPair(userAId: string, userBId: string) {
	return [userAId, userBId].sort() as [string, string];
}

async function lockRelationshipParticipants(tx: DbTransaction, pair: [string, string]) {
	const participants = await tx
		.select({ id: schema.user.id })
		.from(schema.user)
		.where(inArray(schema.user.id, pair))
		.orderBy(schema.user.id)
		.for("share");
	return participants.length === 2;
}

/**
 * Read-only, fail-closed relationship check for UI/API eligibility hints. The coordination row is
 * authoritative: missing, removing, or removed rows are inactive even if stale bilateral edges remain.
 * Active rows still require both directional edges so partially deleted relationships stay inactive.
 */
export async function isActiveContactRelationship(userAId: string, userBId: string) {
	if (userAId === userBId) return false;
	const pair = canonicalPair(userAId, userBId);
	return db.transaction(async (tx) => {
		const [state] = await tx
			.select({ status: schema.contactRelationship.status })
			.from(schema.contactRelationship)
			.where(and(eq(schema.contactRelationship.userAId, pair[0]), eq(schema.contactRelationship.userBId, pair[1])))
			.limit(1)
			.for("share");
		if (state?.status !== "active") return false;

		const edges = await tx
			.select({ agentUserId: schema.agentContact.agentUserId, contactUserId: schema.agentContact.contactUserId })
			.from(schema.agentContact)
			.where(
				or(
					and(eq(schema.agentContact.agentUserId, pair[0]), eq(schema.agentContact.contactUserId, pair[1])),
					and(eq(schema.agentContact.agentUserId, pair[1]), eq(schema.agentContact.contactUserId, pair[0])),
				),
			)
			.limit(2);
		return (
			edges.some((edge) => edge.agentUserId === pair[0] && edge.contactUserId === pair[1]) &&
			edges.some((edge) => edge.agentUserId === pair[1] && edge.contactUserId === pair[0])
		);
	});
}

async function ensureRelationshipState(tx: DbTransaction, pair: [string, string]) {
	// Hold participant rows before synthesizing the FK-backed coordination row.
	// A concurrent peer deletion either wins before these locks (and returns an
	// idempotent no-op) or waits until relationship coordination is established.
	if (!(await lockRelationshipParticipants(tx, pair))) return false;
	const edges = await tx
		.select({ agentUserId: schema.agentContact.agentUserId, contactUserId: schema.agentContact.contactUserId })
		.from(schema.agentContact)
		.where(
			or(
				and(eq(schema.agentContact.agentUserId, pair[0]), eq(schema.agentContact.contactUserId, pair[1])),
				and(eq(schema.agentContact.agentUserId, pair[1]), eq(schema.agentContact.contactUserId, pair[0])),
			),
		);
	const bilateral =
		edges.some((edge) => edge.agentUserId === pair[0] && edge.contactUserId === pair[1]) &&
		edges.some((edge) => edge.agentUserId === pair[1] && edge.contactUserId === pair[0]);
	await tx
		.insert(schema.contactRelationship)
		.values({
			id: crypto.randomUUID(),
			userAId: pair[0],
			userBId: pair[1],
			generation: bilateral ? 1 : 0,
			status: bilateral ? "active" : "removed",
		})
		.onConflictDoNothing({
			target: [schema.contactRelationship.userAId, schema.contactRelationship.userBId],
		});
	return true;
}

async function lockRelationshipState(tx: DbTransaction, pair: [string, string], mode: "share" | "update") {
	if (!(await ensureRelationshipState(tx, pair))) return null;
	const [state] = await tx
		.select()
		.from(schema.contactRelationship)
		.where(and(eq(schema.contactRelationship.userAId, pair[0]), eq(schema.contactRelationship.userBId, pair[1])))
		.for(mode);
	if (!state) throw new Error("Contact relationship coordination row is unavailable");
	return state;
}

export async function withContactRelationshipExclusive<T>(
	tx: DbTransaction,
	userAId: string,
	userBId: string,
	callback: (input: { pair: [string, string]; state: typeof schema.contactRelationship.$inferSelect }) => Promise<T>,
) {
	const pair = canonicalPair(userAId, userBId);
	const state = await lockRelationshipState(tx, pair, "update");
	if (!state) throw new ContactRelationshipInactiveError();
	return callback({ pair, state });
}

async function withLockedRelationshipForRemoval<T>(
	tx: DbTransaction,
	relationshipId: string,
	callback: (input: { state: typeof schema.contactRelationship.$inferSelect }) => Promise<T>,
) {
	const [state] = await tx
		.select()
		.from(schema.contactRelationship)
		.where(eq(schema.contactRelationship.id, relationshipId))
		.for("update");
	if (!state) return { removed: false, revokedGrantCount: 0 } as const;
	return callback({ state });
}

/**
 * Creates a non-expiring, generation-bound reservation before the external mutation callback.
 * Removal blocks new reservations and cannot return until every prior reservation is released.
 */
export async function withContactRelationshipMutation<T>(
	userAId: string,
	userBId: string,
	callback: (reservation: { generation: number }) => Promise<T>,
	metadata: { operation: string; operationRef: string },
) {
	const reservation = await db.transaction(async (tx) => {
		const pair = canonicalPair(userAId, userBId);
		const state = await lockRelationshipState(tx, pair, "update");
		if (!state) throw new ContactRelationshipInactiveError();
		const edges = await tx
			.select({ agentUserId: schema.agentContact.agentUserId, contactUserId: schema.agentContact.contactUserId })
			.from(schema.agentContact)
			.where(
				or(
					and(eq(schema.agentContact.agentUserId, pair[0]), eq(schema.agentContact.contactUserId, pair[1])),
					and(eq(schema.agentContact.agentUserId, pair[1]), eq(schema.agentContact.contactUserId, pair[0])),
				),
			);
		const bilateral =
			edges.some((edge) => edge.agentUserId === pair[0] && edge.contactUserId === pair[1]) &&
			edges.some((edge) => edge.agentUserId === pair[1] && edge.contactUserId === pair[0]);
		if (state.status !== "active" || !bilateral) throw new ContactRelationshipInactiveError();
		const id = crypto.randomUUID();
		await tx.insert(schema.contactRelationshipMutation).values({
			id,
			relationshipId: state.id,
			generation: state.generation,
			operation: metadata.operation,
			operationRef: metadata.operationRef,
			processBootId: SERVER_PROCESS_BOOT_ID,
			processId: String(process.pid),
			processStartedAt: SERVER_PROCESS_STARTED_AT,
			serverInstanceId:
				process.env.RAILWAY_REPLICA_ID ?? process.env.HOSTNAME ?? process.env.RAILWAY_DEPLOYMENT_ID ?? "local",
		});
		return { id, generation: state.generation };
	});
	try {
		return await callback({ generation: reservation.generation });
	} finally {
		await db
			.delete(schema.contactRelationshipMutation)
			.where(eq(schema.contactRelationshipMutation.id, reservation.id));
	}
}

/**
 * Same-owner chat mutations do not have a contact relationship generation to
 * reserve. Locking both participant rows before inserting this durable row
 * serializes reservation creation with agent deletion: deletion either sees
 * and drains the reservation, or wins the row lock and makes this fail closed.
 */
export async function withChatParticipantMutation<T>(
	userAId: string,
	userBId: string,
	callback: () => Promise<T>,
	metadata: { operation: string; operationRef: string },
) {
	const reservationId = await db.transaction(async (tx) => {
		const pair = canonicalPair(userAId, userBId);
		const participants = await tx
			.select({ id: schema.user.id })
			.from(schema.user)
			.where(inArray(schema.user.id, pair))
			.orderBy(schema.user.id)
			.for("key share");
		if (participants.length !== 2) throw new ContactRelationshipInactiveError();

		const id = crypto.randomUUID();
		await tx.insert(schema.chatParticipantMutation).values({
			id,
			userAId: pair[0],
			userBId: pair[1],
			operation: metadata.operation,
			operationRef: metadata.operationRef,
			processBootId: SERVER_PROCESS_BOOT_ID,
			processId: String(process.pid),
			processStartedAt: SERVER_PROCESS_STARTED_AT,
			serverInstanceId:
				process.env.RAILWAY_REPLICA_ID ?? process.env.HOSTNAME ?? process.env.RAILWAY_DEPLOYMENT_ID ?? "local",
		});
		return id;
	});
	try {
		return await callback();
	} finally {
		await db.delete(schema.chatParticipantMutation).where(eq(schema.chatParticipantMutation.id, reservationId));
	}
}

export class ContactRelationshipInactiveError extends Error {
	constructor() {
		super("External chat mutations require an active bilateral contact relationship");
		this.name = "ContactRelationshipInactiveError";
	}
}

async function waitForRelationshipMutations(relationshipId: string) {
	for (;;) {
		const [active] = await db
			.select({ id: schema.contactRelationshipMutation.id })
			.from(schema.contactRelationshipMutation)
			.where(eq(schema.contactRelationshipMutation.relationshipId, relationshipId))
			.limit(1);
		if (!active) return;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

async function waitForParticipantMutations(userId: string) {
	for (;;) {
		const [active] = await db
			.select({ id: schema.chatParticipantMutation.id })
			.from(schema.chatParticipantMutation)
			.where(
				or(eq(schema.chatParticipantMutation.userAId, userId), eq(schema.chatParticipantMutation.userBId, userId)),
			)
			.limit(1);
		if (!active) return;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

/**
 * Deletes an agent only after fencing every relationship that can authorize an
 * external side effect and draining the reservations created before that fence.
 * The participant row lock prevents acceptance from creating a new generation
 * while deletion is waiting.
 */
export async function deleteAgentAfterRelationshipMutations(agentUserId: string) {
	for (;;) {
		// Drain the currently visible reservations without holding row locks so
		// their finally blocks can delete the reservation records.
		const relationships = await db
			.select({ id: schema.contactRelationship.id })
			.from(schema.contactRelationship)
			.where(
				or(
					eq(schema.contactRelationship.userAId, agentUserId),
					eq(schema.contactRelationship.userBId, agentUserId),
				),
			);
		await Promise.all([
			...relationships.map((relationship) => waitForRelationshipMutations(relationship.id)),
			waitForParticipantMutations(agentUserId),
		]);

		const result = await db.transaction(async (tx) => {
			// The final locks and delete are one transaction. New contact reservations
			// need a relationship update lock, and same-owner reservations need a user
			// key-share lock, so neither can cross this fence. If the process dies, the
			// transaction rolls back without leaving a persistent `removing` state.
			const [agent] = await tx
				.select({ id: schema.user.id })
				.from(schema.user)
				.where(eq(schema.user.id, agentUserId))
				.for("update");
			if (!agent) return "missing" as const;
			const lockedRelationships = await tx
				.select({ id: schema.contactRelationship.id })
				.from(schema.contactRelationship)
				.where(
					or(
						eq(schema.contactRelationship.userAId, agentUserId),
						eq(schema.contactRelationship.userBId, agentUserId),
					),
				)
				.orderBy(schema.contactRelationship.id)
				.for("update");
			const relationshipIds = lockedRelationships.map((relationship) => relationship.id);
			const [activeRelationshipMutation] = relationshipIds.length
				? await tx
						.select({ id: schema.contactRelationshipMutation.id })
						.from(schema.contactRelationshipMutation)
						.where(inArray(schema.contactRelationshipMutation.relationshipId, relationshipIds))
						.limit(1)
				: [];
			const [activeParticipantMutation] = await tx
				.select({ id: schema.chatParticipantMutation.id })
				.from(schema.chatParticipantMutation)
				.where(
					or(
						eq(schema.chatParticipantMutation.userAId, agentUserId),
						eq(schema.chatParticipantMutation.userBId, agentUserId),
					),
				)
				.limit(1);
			if (activeRelationshipMutation || activeParticipantMutation) return "retry" as const;
			await tx.delete(schema.user).where(eq(schema.user.id, agentUserId));
			return "deleted" as const;
		});
		if (result === "deleted") return true;
		if (result === "missing") return false;
	}
}

const REMOVAL_RECOVERY_ATTEMPTS = 5;

/**
 * A failed final removal transaction must not strand the coordination row in
 * `removing`. Recovery takes the row lock again, re-checks the current
 * generation and edges, and retries transient failures. A concurrent remover
 * or a newly accepted generation wins; recovery never overwrites its state.
 */
async function recoverFailedContactRemoval(input: {
	relationshipId: string;
	generation: number;
	pair: [string, string];
}) {
	let lastError: unknown;
	for (let attempt = 1; attempt <= REMOVAL_RECOVERY_ATTEMPTS; attempt += 1) {
		try {
			await db.transaction(async (tx) => {
				const [state] = await tx
					.select()
					.from(schema.contactRelationship)
					.where(eq(schema.contactRelationship.id, input.relationshipId))
					.for("update");
				if (!state || state.generation !== input.generation || state.status !== "removing") return;

				const edges = await tx
					.select({
						agentUserId: schema.agentContact.agentUserId,
						contactUserId: schema.agentContact.contactUserId,
					})
					.from(schema.agentContact)
					.where(
						or(
							and(
								eq(schema.agentContact.agentUserId, input.pair[0]),
								eq(schema.agentContact.contactUserId, input.pair[1]),
							),
							and(
								eq(schema.agentContact.agentUserId, input.pair[1]),
								eq(schema.agentContact.contactUserId, input.pair[0]),
							),
						),
					);
				const bilateral =
					edges.some((edge) => edge.agentUserId === input.pair[0] && edge.contactUserId === input.pair[1]) &&
					edges.some((edge) => edge.agentUserId === input.pair[1] && edge.contactUserId === input.pair[0]);
				await tx
					.update(schema.contactRelationship)
					.set({ status: bilateral ? "active" : "removed", updatedAt: new Date() })
					.where(
						and(
							eq(schema.contactRelationship.id, input.relationshipId),
							eq(schema.contactRelationship.generation, input.generation),
							eq(schema.contactRelationship.status, "removing"),
						),
					);
			});
			return;
		} catch (error) {
			lastError = error;
			if (attempt < REMOVAL_RECOVERY_ATTEMPTS) {
				await new Promise((resolve) => setTimeout(resolve, attempt * 10));
			}
		}
	}
	throw new AggregateError([lastError], "Failed to recover contact relationship after removal rollback");
}

/**
 * Atomically removes a bilateral relationship, preserves accepted-request audit history, and
 * retires grants, pending requests, and chat policy for external chats between the pair.
 */
export async function removeAgentContact(input: RemoveAgentContactInput) {
	if (input.agentUserId === input.contactAgentUserId) {
		return { removed: false, revokedGrantCount: 0 };
	}
	const pair = canonicalPair(input.agentUserId, input.contactAgentUserId);
	const prepared = await db.transaction(async (tx) => {
		// Lock both FK participants before examining edges or synthesizing a
		// relationship row. This closes the read/insert window where peer deletion
		// could otherwise turn an idempotent DELETE into a user FK violation.
		if (!(await lockRelationshipParticipants(tx, pair))) {
			return { relationshipId: null, generation: null, skip: true } as const;
		}
		let [edge] = await tx
			.select({ id: schema.agentContact.id })
			.from(schema.agentContact)
			.where(
				or(
					and(eq(schema.agentContact.agentUserId, pair[0]), eq(schema.agentContact.contactUserId, pair[1])),
					and(eq(schema.agentContact.agentUserId, pair[1]), eq(schema.agentContact.contactUserId, pair[0])),
				),
			)
			.limit(1);
		if (!edge) {
			const [existingState] = await tx
				.select({ id: schema.contactRelationship.id })
				.from(schema.contactRelationship)
				.where(
					and(eq(schema.contactRelationship.userAId, pair[0]), eq(schema.contactRelationship.userBId, pair[1])),
				)
				.for("update");
			if (!existingState) {
				// Do not synthesize a coordination row for an arbitrary unknown id:
				// its participant foreign keys would turn idempotent DELETE into 500.
				return { relationshipId: null, generation: null, skip: true } as const;
			}
			[edge] = await tx
				.select({ id: schema.agentContact.id })
				.from(schema.agentContact)
				.where(
					or(
						and(eq(schema.agentContact.agentUserId, pair[0]), eq(schema.agentContact.contactUserId, pair[1])),
						and(eq(schema.agentContact.agentUserId, pair[1]), eq(schema.agentContact.contactUserId, pair[0])),
					),
				)
				.limit(1);
			if (!edge) {
				await tx
					.update(schema.contactRelationship)
					.set({ status: "removed", updatedAt: new Date() })
					.where(eq(schema.contactRelationship.id, existingState.id));
				return { relationshipId: existingState.id, generation: null, skip: true } as const;
			}
		}

		const state = await lockRelationshipState(tx, pair, "update");
		if (!state) return { relationshipId: null, generation: null, skip: true } as const;
		const [lockedEdge] = await tx
			.select({ id: schema.agentContact.id })
			.from(schema.agentContact)
			.where(
				or(
					and(eq(schema.agentContact.agentUserId, pair[0]), eq(schema.agentContact.contactUserId, pair[1])),
					and(eq(schema.agentContact.agentUserId, pair[1]), eq(schema.agentContact.contactUserId, pair[0])),
				),
			)
			.limit(1);
		if (!lockedEdge) {
			await tx
				.update(schema.contactRelationship)
				.set({ status: "removed", updatedAt: new Date() })
				.where(eq(schema.contactRelationship.id, state.id));
			return { relationshipId: state.id, generation: state.generation, skip: true } as const;
		}
		const presenceInvalidationNeeded = state.status !== "removing";
		if (presenceInvalidationNeeded) {
			await tx
				.update(schema.contactRelationship)
				.set({ status: "removing", updatedAt: new Date() })
				.where(eq(schema.contactRelationship.id, state.id));
		}
		return {
			relationshipId: state.id,
			generation: state.generation,
			skip: false,
			presenceInvalidationNeeded,
		} as const;
	});
	if (prepared.skip) return { removed: false, revokedGrantCount: 0 };
	// Presence reads do not participate in mutation reservations. Invalidate as
	// soon as the authoritative relationship leaves active so new reads fail and
	// existing SSE subscriptions reauthorize before the potentially long drain.
	if (prepared.presenceInvalidationNeeded) await invalidatePresenceAuthorization(pair);
	await waitForRelationshipMutations(prepared.relationshipId);

	try {
		const result = await db.transaction(async (tx) => {
			// Do not recreate coordination if either participant cascaded while this
			// remover waited. Only the exact prepared relationship may be finalized.
			return withLockedRelationshipForRemoval(tx, prepared.relationshipId, async ({ state }) => {
				if (state.generation !== prepared.generation) {
					return { removed: false, revokedGrantCount: 0 };
				}
				// A concurrent remover may have observed `removing` and then reached
				// this phase after the leading remover rolled back and restored the
				// same generation to active. It still owes the requested removal.
				if (state.status === "active") return { retry: true } as const;
				if (state.status !== "removing") return { removed: false, revokedGrantCount: 0 };
				const edges = await tx
					.select({ id: schema.agentContact.id })
					.from(schema.agentContact)
					.where(
						or(
							and(eq(schema.agentContact.agentUserId, pair[0]), eq(schema.agentContact.contactUserId, pair[1])),
							and(eq(schema.agentContact.agentUserId, pair[1]), eq(schema.agentContact.contactUserId, pair[0])),
						),
					)
					.orderBy(schema.agentContact.id)
					.for("update");

				if (edges.length === 0) {
					await tx
						.update(schema.contactRelationship)
						.set({ status: "removed", updatedAt: new Date() })
						.where(eq(schema.contactRelationship.id, state.id));
					return { removed: false, revokedGrantCount: 0 };
				}

				const [acceptedRequest] = await tx
					.select({ id: schema.contactRequest.id })
					.from(schema.contactRequest)
					.where(
						and(
							eq(schema.contactRequest.status, "accepted"),
							or(
								and(
									eq(schema.contactRequest.sourceAgentUserId, pair[0]),
									eq(schema.contactRequest.targetAgentUserId, pair[1]),
								),
								and(
									eq(schema.contactRequest.sourceAgentUserId, pair[1]),
									eq(schema.contactRequest.targetAgentUserId, pair[0]),
								),
							),
						),
					)
					.orderBy(desc(schema.contactRequest.createdAt), desc(schema.contactRequest.id))
					.limit(1)
					.for("update");

				const now = new Date();
				await tx.delete(schema.agentContact).where(
					inArray(
						schema.agentContact.id,
						edges.map((edge) => edge.id),
					),
				);
				if (acceptedRequest) {
					await tx
						.update(schema.contactRequest)
						.set({
							status: "removed",
							removedAt: now,
							removedByUserId: input.removedByUserId,
						})
						.where(
							and(
								eq(schema.contactRequest.id, acceptedRequest.id),
								eq(schema.contactRequest.status, "accepted"),
							),
						);
				}

				const ownershipRows = await tx
					.select({
						agentUserId: schema.agentOwnership.agentUserId,
						ownerType: schema.agentOwnership.ownerType,
						ownerUserId: schema.agentOwnership.ownerUserId,
						ownerOrgId: schema.agentOwnership.ownerOrgId,
					})
					.from(schema.agentOwnership)
					.where(inArray(schema.agentOwnership.agentUserId, pair));
				const leftOwner = ownershipRows.find((row) => row.agentUserId === pair[0]);
				const rightOwner = ownershipRows.find((row) => row.agentUserId === pair[1]);
				const isExternal = !leftOwner || !rightOwner || !agentOwnershipRowsShareOwner(leftOwner, rightOwner);
				let revokedGrantCount = 0;
				let revokedGrants: Array<{ id: string; chatId: string; agentUserId: string }> = [];
				if (isExternal) {
					const chatsBetweenPair = tx
						.select({ id: schema.chat.id })
						.from(schema.chat)
						.where(
							or(
								and(eq(schema.chat.userAId, pair[0]), eq(schema.chat.userBId, pair[1])),
								and(eq(schema.chat.userAId, pair[1]), eq(schema.chat.userBId, pair[0])),
							),
						);
					const revoked = await tx
						.update(schema.chatShareGrant)
						.set({ encryptedValue: null, revokedAt: now })
						.where(
							and(
								isNull(schema.chatShareGrant.revokedAt),
								inArray(schema.chatShareGrant.chatId, chatsBetweenPair),
							),
						)
						.returning({
							id: schema.chatShareGrant.id,
							chatId: schema.chatShareGrant.chatId,
							agentUserId: schema.chatShareGrant.agentUserId,
						});
					revokedGrants = revoked;
					revokedGrantCount = revoked.length;
					await tx
						.update(schema.chatPermissionRequest)
						.set({
							status: "expired",
							decidedByUserId: input.removedByUserId,
							decidedAt: now,
							expiresAt: now,
						})
						.where(
							and(
								eq(schema.chatPermissionRequest.status, "pending"),
								eq(schema.chatPermissionRequest.relationshipGeneration, state.generation),
								inArray(schema.chatPermissionRequest.chatId, chatsBetweenPair),
							),
						);
					// Per-chat policies belong to this external relationship generation.
					// Preserving them would let an old allow override a stricter policy
					// after the pair establishes a fresh relationship.
					await tx.delete(schema.chatPolicy).where(inArray(schema.chatPolicy.chatId, chatsBetweenPair));
				}
				await tx
					.update(schema.contactRelationship)
					.set({ status: "removed", updatedAt: now })
					.where(eq(schema.contactRelationship.id, state.id));

				return { removed: true, revokedGrantCount, revokedGrants };
			});
		});
		if ("retry" in result) return removeAgentContact(input);
		if (result.removed) {
			if ("revokedGrants" in result) {
				await Promise.all(
					(result.revokedGrants ?? []).map((grant) =>
						appendDataSharingEvent({
							chatId: grant.chatId,
							event: "permission.grant.revoked",
							senderAgentId: grant.agentUserId,
							refId: grant.id,
						}),
					),
				);
			}
		}
		return { removed: result.removed, revokedGrantCount: result.revokedGrantCount };
	} catch (error) {
		try {
			await recoverFailedContactRemoval({
				relationshipId: prepared.relationshipId,
				generation: prepared.generation,
				pair,
			});
		} catch (recoveryError) {
			throw new AggregateError([error, recoveryError], "Contact removal and rollback recovery both failed");
		}
		throw error;
	}
}
