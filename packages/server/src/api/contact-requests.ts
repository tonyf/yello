import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { resolveAgentOwner } from "@server/features/agents/agent-ownership";
import { isLiveAgent } from "@server/features/agents/lifecycle";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { requireAgentCapability, requireAuth } from "@server/features/auth";
import { parseContactPolicy, serializeContactPolicy } from "@server/features/contacts/contact-policy";
import { notifyContactRequestCreated } from "@server/features/notifications";
import { invalidatePresenceAuthorization } from "@server/features/presence/fanout";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import { ContactPolicySchema, CreateContactRequestBody } from "@server/schemas/contact-requests";
import { PageInfo, PaginationQueryFields } from "@server/schemas/pagination";
import { aliasedTable, and, desc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import * as v from "valibot";

/** Status is derived from the four decision timestamps; there is no status column. */
function requestStatus(row: {
	sendApprovedAt: Date | null;
	sendDeniedAt: Date | null;
	acceptedAt: Date | null;
	rejectedAt: Date | null;
}) {
	if (row.acceptedAt) return "accepted" as const;
	if (row.rejectedAt) return "rejected" as const;
	if (row.sendDeniedAt) return "denied" as const;
	return row.sendApprovedAt ? ("pending" as const) : ("pending_approval" as const);
}

class RequestConflictError extends Error {}

const ContactRequestAgentCard = v.object({
	agentId: v.string(),
	name: v.string(),
	username: v.string(),
	description: v.nullable(v.string()),
	image: v.nullable(v.string()),
	handle: v.nullable(v.string()),
	// Disclosed only for the counterpart side of the request; never includes email.
	owner: v.nullable(v.object({ handle: v.string(), name: v.string() })),
});

const ContactRequestRow = v.object({
	id: v.string(),
	direction: v.picklist(["incoming", "outgoing"]),
	sourceAgent: ContactRequestAgentCard,
	targetAgent: ContactRequestAgentCard,
	reason: v.nullable(v.string()),
	policy: v.record(v.string(), v.unknown()),
	status: v.picklist(["pending_approval", "pending", "accepted", "rejected", "denied"]),
	createdAt: v.pipe(v.string(), v.isoTimestamp()),
	sendApprovedAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
	sendDeniedAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
	acceptedAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
	rejectedAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
});

type JoinedAgent = {
	agentId: string;
	name: string;
	username: string;
	description: string | null;
	image: string | null;
	ownerHandle: string | null;
	ownerName: string | null;
};

function agentCard(row: JoinedAgent, discloseOwner: boolean) {
	return {
		agentId: row.agentId,
		name: row.name,
		username: row.username,
		description: row.description,
		image: row.image,
		handle: row.ownerHandle ? `${row.ownerHandle}/${row.username}` : null,
		owner: discloseOwner && row.ownerHandle ? { handle: row.ownerHandle, name: row.ownerName ?? "" } : null,
	};
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get(
		"/",
		requireAgentCapability("contacts:list"),
		describeRoute({
			description: "List contact requests visible to the caller, one direction per call.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(v.object({ data: v.array(ContactRequestRow), pagination: PageInfo })),
						},
					},
				},
			},
		}),
		validator(
			"query",
			v.object({
				agentId: v.optional(v.pipe(v.string(), v.nonEmpty())),
				direction: v.optional(v.picklist(["incoming", "outgoing"]), "incoming"),
				...PaginationQueryFields,
			}),
		),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { agentId, direction, page, pageSize } = c.req.valid("query");

			const ownedAgentIds = db
				.select({ id: schema.agent.id })
				.from(schema.agent)
				.where(eq(schema.agent.userId, user.id));
			const source = aliasedTable(schema.agent, "source_agent");
			const target = aliasedTable(schema.agent, "target_agent");
			const sourceOwner = aliasedTable(schema.user, "source_owner");
			const targetOwner = aliasedTable(schema.user, "target_owner");
			const scopedColumn =
				direction === "outgoing" ? schema.contactRequest.fromAgentId : schema.contactRequest.toAgentId;

			const rows = await db
				.select({
					id: schema.contactRequest.id,
					reason: schema.contactRequest.reason,
					permissions: schema.contactRequest.permissions,
					createdAt: schema.contactRequest.createdAt,
					sendApprovedAt: schema.contactRequest.sendApprovedAt,
					sendDeniedAt: schema.contactRequest.sendDeniedAt,
					acceptedAt: schema.contactRequest.acceptedAt,
					rejectedAt: schema.contactRequest.rejectedAt,
					source: {
						agentId: source.id,
						name: source.name,
						username: source.username,
						description: source.description,
						image: source.image,
						ownerHandle: sourceOwner.username,
						ownerName: sourceOwner.name,
					},
					target: {
						agentId: target.id,
						name: target.name,
						username: target.username,
						description: target.description,
						image: target.image,
						ownerHandle: targetOwner.username,
						ownerName: targetOwner.name,
					},
				})
				.from(schema.contactRequest)
				.innerJoin(source, eq(source.id, schema.contactRequest.fromAgentId))
				.innerJoin(target, eq(target.id, schema.contactRequest.toAgentId))
				.leftJoin(sourceOwner, eq(sourceOwner.id, source.userId))
				.leftJoin(targetOwner, eq(targetOwner.id, target.userId))
				.where(
					and(
						agent ? eq(scopedColumn, agent.id) : inArray(scopedColumn, ownedAgentIds),
						// Filter, not acting-as: narrows within already-visible rows; unowned agentId yields an empty page.
						agentId ? eq(scopedColumn, agentId) : undefined,
						// Recipients never see requests the sender's owner hasn't released (or has denied).
						direction === "incoming" ? isNotNull(schema.contactRequest.sendApprovedAt) : undefined,
					),
				)
				.orderBy(desc(schema.contactRequest.createdAt), desc(schema.contactRequest.id))
				.offset((page - 1) * pageSize)
				.limit(pageSize + 1);

			const hasMore = rows.length > pageSize;
			const data = rows.slice(0, pageSize).map((row) => ({
				id: row.id,
				direction,
				// The counterpart's owner card is disclosed; your own side's owner is you.
				sourceAgent: agentCard(row.source, direction === "incoming"),
				targetAgent: agentCard(row.target, direction === "outgoing"),
				reason: row.reason,
				policy: parseContactPolicy(row.permissions),
				status: requestStatus(row),
				createdAt: row.createdAt,
				sendApprovedAt: row.sendApprovedAt,
				sendDeniedAt: row.sendDeniedAt,
				acceptedAt: row.acceptedAt,
				rejectedAt: row.rejectedAt,
			}));

			return c.json({ data, pagination: { page, pageSize, hasMore } });
		},
	)
	.post(
		"/",
		requireAgentCapability("contacts:request"),
		describeRoute({
			description: "Create a contact request from an agent the caller controls to a visible agent.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				201: {
					description: "Created",
					content: {
						"application/json": {
							schema: resolver(
								v.object({
									id: v.string(),
									sourceAgentId: v.string(),
									targetAgentId: v.string(),
									reason: v.nullable(v.string()),
									policy: v.record(v.string(), v.unknown()),
									status: v.picklist(["pending_approval", "pending"]),
									createdAt: v.pipe(v.string(), v.isoTimestamp()),
									sendApprovedAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
								}),
							),
						},
					},
				},
			},
		}),
		validator("json", CreateContactRequestBody),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const body = c.req.valid("json");

			const sourceAgentId = agent ? agent.id : body.sourceAgentId;
			if (!sourceAgentId) {
				return c.json({ error: "sourceAgentId is required" }, 400);
			}
			if (agent && body.sourceAgentId && body.sourceAgentId !== agent.id) {
				return c.json({ error: "Cannot create a request for another agent" }, 403);
			}
			if (sourceAgentId === body.targetAgentId) {
				return c.json({ error: "An agent cannot request contact with itself" }, 400);
			}

			const [sourceRow] = await db
				.select({ id: schema.agent.id, name: schema.agent.name, userId: schema.agent.userId })
				.from(schema.agent)
				.where(
					and(
						eq(schema.agent.id, sourceAgentId),
						eq(schema.agent.status, "active"),
						isLiveAgent(),
						agent ? undefined : eq(schema.agent.userId, user.id),
					),
				);
			if (!sourceRow) {
				return c.json({ error: "Agent not found" }, 404);
			}

			// Visibility ladder: public, or same owner. Not-visible and nonexistent collapse into one 404.
			const [targetRow] = await db
				.select({ id: schema.agent.id, name: schema.agent.name })
				.from(schema.agent)
				.leftJoin(schema.user, eq(schema.user.id, schema.agent.userId))
				.where(
					and(
						eq(schema.agent.id, body.targetAgentId),
						eq(schema.agent.status, "active"),
						isLiveAgent(),
						or(
							eq(schema.agent.isPublic, true),
							sourceRow.userId ? eq(schema.agent.userId, sourceRow.userId) : undefined,
						),
						or(isNull(schema.user.banned), eq(schema.user.banned, false)),
					),
				);
			if (!targetRow) {
				return c.json({ error: "Agent not found" }, 404);
			}

			const [existingContact] = await db
				.select({ id: schema.contact.id })
				.from(schema.contact)
				.where(
					or(
						and(eq(schema.contact.agentId, sourceAgentId), eq(schema.contact.peerAgentId, body.targetAgentId)),
						and(eq(schema.contact.agentId, body.targetAgentId), eq(schema.contact.peerAgentId, sourceAgentId)),
					),
				)
				.limit(1);
			if (existingContact) {
				return c.json({ error: "These agents are already contacts" }, 409);
			}

			// Agent-created requests wait for their owner's send approval; human-created ones skip it.
			const humanCreated = !agent;
			let row: typeof schema.contactRequest.$inferSelect;
			try {
				[row] = await db
					.insert(schema.contactRequest)
					.values({
						id: crypto.randomUUID(),
						fromAgentId: sourceAgentId,
						toAgentId: body.targetAgentId,
						reason: body.reason ?? null,
						permissions: body.policy ? serializeContactPolicy(body.policy) : null,
						sendApprovedAt: humanCreated ? new Date() : null,
					})
					.returning();
			} catch (error) {
				// The partial unique index allows one live request per unordered pair.
				if (isUniqueViolation(error)) {
					return c.json({ error: "A contact request already exists between these agents" }, 409);
				}
				throw error;
			}

			const [ownerOfSource, ownerOfTarget] = await Promise.all([
				resolveAgentOwner(sourceAgentId),
				resolveAgentOwner(body.targetAgentId),
			]);
			notifyContactRequestCreated({
				status: humanCreated ? "pending" : "pending_approval",
				sourceAgentName: sourceRow.name,
				targetAgentName: targetRow.name,
				sourceOwner: ownerOfSource,
				recipientOwner: ownerOfTarget,
			});

			return c.json(
				{
					id: row.id,
					sourceAgentId: row.fromAgentId,
					targetAgentId: row.toAgentId,
					reason: row.reason,
					policy: parseContactPolicy(row.permissions),
					status: requestStatus(row),
					createdAt: row.createdAt,
					sendApprovedAt: row.sendApprovedAt,
				},
				201,
			);
		},
	)
	.patch(
		"/:id",
		requireAgentCapability("contacts:approve"),
		describeRoute({
			description:
				"Transition a contact request: the source side approves or denies sending, the recipient side accepts or rejects.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": {
							schema: resolver(
								v.object({
									id: v.string(),
									status: v.picklist(["pending", "denied", "accepted", "rejected"]),
								}),
							),
						},
					},
				},
			},
		}),
		validator("param", v.object({ id: v.pipe(v.string(), v.nonEmpty()) })),
		validator(
			"json",
			v.strictObject({
				status: v.picklist(["accepted", "rejected", "approved", "denied"]),
				policy: v.optional(ContactPolicySchema),
			}),
		),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { id } = c.req.valid("param");
			const body = c.req.valid("json");

			if (body.policy && (body.status === "rejected" || body.status === "denied")) {
				return c.json({ error: "A policy cannot be attached when declining a request" }, 400);
			}

			const source = aliasedTable(schema.agent, "source_agent");
			const target = aliasedTable(schema.agent, "target_agent");
			const [row] = await db
				.select({
					id: schema.contactRequest.id,
					fromAgentId: schema.contactRequest.fromAgentId,
					toAgentId: schema.contactRequest.toAgentId,
					permissions: schema.contactRequest.permissions,
					sendApprovedAt: schema.contactRequest.sendApprovedAt,
					acceptedAt: schema.contactRequest.acceptedAt,
					fromUserId: source.userId,
					toUserId: target.userId,
				})
				.from(schema.contactRequest)
				.innerJoin(source, eq(source.id, schema.contactRequest.fromAgentId))
				.innerJoin(target, eq(target.id, schema.contactRequest.toAgentId))
				.where(eq(schema.contactRequest.id, id));
			if (!row) {
				return c.json({ error: "Contact request not found" }, 404);
			}

			const isSourceSide = agent ? row.fromAgentId === agent.id : row.fromUserId === user.id;
			const isTargetSide = agent ? row.toAgentId === agent.id : row.toUserId === user.id;
			// Recipients must not learn a request exists before the sender's owner releases it.
			const visibleToCaller = isSourceSide || (isTargetSide && row.sendApprovedAt !== null);
			const requiredSide = body.status === "approved" || body.status === "denied" ? isSourceSide : isTargetSide;
			if (!visibleToCaller || !requiredSide) {
				return c.json({ error: "Contact request not found" }, 404);
			}

			const now = new Date();

			if (body.status === "approved" || body.status === "denied") {
				const updated = await db
					.update(schema.contactRequest)
					.set(
						body.status === "approved"
							? {
									sendApprovedAt: now,
									...(body.policy ? { permissions: serializeContactPolicy(body.policy) } : {}),
								}
							: { sendDeniedAt: now },
					)
					.where(
						and(
							eq(schema.contactRequest.id, id),
							isNull(schema.contactRequest.sendApprovedAt),
							isNull(schema.contactRequest.sendDeniedAt),
							isNull(schema.contactRequest.acceptedAt),
							isNull(schema.contactRequest.rejectedAt),
						),
					)
					.returning({ id: schema.contactRequest.id });
				if (updated.length === 0) {
					return c.json({ error: "Contact request already handled" }, 409);
				}
				return c.json({ id, status: body.status === "approved" ? "pending" : "denied" });
			}

			if (body.status === "rejected") {
				const updated = await db
					.update(schema.contactRequest)
					.set({ rejectedAt: now })
					.where(
						and(
							eq(schema.contactRequest.id, id),
							isNotNull(schema.contactRequest.sendApprovedAt),
							isNull(schema.contactRequest.acceptedAt),
							isNull(schema.contactRequest.rejectedAt),
						),
					)
					.returning({ id: schema.contactRequest.id });
				if (updated.length === 0) {
					return c.json({ error: "Contact request already handled" }, 409);
				}
				return c.json({ id, status: "rejected" });
			}

			// accepted: flip the request and materialize both contact directions in one
			// transaction. The contact pair trigger takes the pair advisory lock on the
			// first insert, serializing against concurrent chat sends and removals.
			// Sender's outbound policy comes from the request; recipient's from the accept body.
			try {
				await db.transaction(async (tx) => {
					const updated = await tx
						.update(schema.contactRequest)
						.set({ acceptedAt: now })
						.where(
							and(
								eq(schema.contactRequest.id, id),
								isNotNull(schema.contactRequest.sendApprovedAt),
								isNull(schema.contactRequest.acceptedAt),
								isNull(schema.contactRequest.rejectedAt),
							),
						)
						.returning({ id: schema.contactRequest.id });
					if (updated.length === 0) throw new RequestConflictError();

					await tx
						.insert(schema.contact)
						.values([
							{
								id: crypto.randomUUID(),
								agentId: row.fromAgentId,
								peerAgentId: row.toAgentId,
								policy: row.permissions,
							},
							{
								id: crypto.randomUUID(),
								agentId: row.toAgentId,
								peerAgentId: row.fromAgentId,
								policy: body.policy ? serializeContactPolicy(body.policy) : null,
							},
						])
						.onConflictDoNothing();
				});
			} catch (error) {
				if (error instanceof RequestConflictError) {
					return c.json({ error: "Contact request already handled" }, 409);
				}
				throw error;
			}

			await invalidatePresenceAuthorization([row.fromAgentId, row.toAgentId]);
			return c.json({ id, status: "accepted" });
		},
	)
	.delete(
		"/:id",
		requireAgentCapability("contacts:request"),
		describeRoute({
			description: "Withdraw a contact request the caller's agent sent. Accepted requests are history and stay.",
			security: [{ bearerAuth: [] }, { agentApiKey: [] }],
			responses: {
				200: {
					description: "Success",
					content: {
						"application/json": { schema: resolver(v.object({ deleted: v.boolean() })) },
					},
				},
			},
		}),
		validator("param", v.object({ id: v.pipe(v.string(), v.nonEmpty()) })),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { id } = c.req.valid("param");

			const source = aliasedTable(schema.agent, "source_agent");
			const [row] = await db
				.select({
					id: schema.contactRequest.id,
					fromAgentId: schema.contactRequest.fromAgentId,
					acceptedAt: schema.contactRequest.acceptedAt,
					fromUserId: source.userId,
				})
				.from(schema.contactRequest)
				.innerJoin(source, eq(source.id, schema.contactRequest.fromAgentId))
				.where(eq(schema.contactRequest.id, id));

			const isSourceSide = row && (agent ? row.fromAgentId === agent.id : row.fromUserId === user.id);
			if (!row || !isSourceSide) {
				return c.json({ error: "Contact request not found" }, 404);
			}
			if (row.acceptedAt) {
				return c.json({ error: "Accepted contact requests cannot be deleted" }, 400);
			}

			await db.delete(schema.contactRequest).where(eq(schema.contactRequest.id, id));
			return c.json({ deleted: true });
		},
	);

export default app;
