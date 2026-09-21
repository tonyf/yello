import { type DbTransaction, db } from "@server/db";
import * as s from "@server/db/schema";
import { AGENT_CAPABILITY } from "@server/features/agents/capabilities";
import { type AuthenticatedAuthType, requireAgent, requireAgentCapability, requireAuth } from "@server/features/auth";
import { boardAccess, boardAuthor, boardContent, boardError, notifyBoard } from "@server/features/swarms/board";
import { publishSwarmChange, swarmEvents } from "@server/features/swarms/events";
import { serverUsageIdentity, trackServerOperation } from "@server/http/server-usage";
import { rateLimit } from "@server/infra/rate-limit";
import { captureServerUsage } from "@server/infra/server-usage";
import { advisorySSE } from "@server/infra/sse";
import {
	BoardBriefSaveResponse,
	BoardErrorResponse,
	BoardFeedQuery,
	BoardInboxResponse,
	BoardParams,
	BoardPublishResponse,
	BoardReadResponse,
	BoardResponse,
	BoardThreadQuery,
	BoardThreadResponse,
	BriefBody,
	PostBody,
	PostParams,
	ReadNotificationsBody,
} from "@server/schemas/swarm-board";
import { and, arrayContains, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import type { z } from "zod";

function boardDocumentation(description: string, response: z.ZodType, status = 200) {
	return describeRoute({
		description,
		tags: ["Swarms"],
		security: [{ bearerAuth: [] }],
		responses: {
			[status]: { description: "Success", content: { "application/json": { schema: resolver(response) } } },
			403: {
				description: "Required capability is missing",
				content: { "application/json": { schema: resolver(BoardErrorResponse) } },
			},
			404: {
				description: "Resource not found or participant access required",
				content: { "application/json": { schema: resolver(BoardErrorResponse) } },
			},
			409: {
				description: "Swarm ended, brief changed, or sharing is restricted",
				content: { "application/json": { schema: resolver(BoardErrorResponse) } },
			},
		},
	});
}

const read = requireAgentCapability(AGENT_CAPABILITY.swarmsRead);

const write = requireAgentCapability(AGENT_CAPABILITY.swarmsManage);

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get(
		"/:swarmId/board",
		boardDocumentation("Read the private swarm board and shared brief.", BoardResponse, 200),
		read,
		validator("param", BoardParams),
		validator("query", BoardFeedQuery),
		async (c) => {
			const { swarmId } = c.req.valid("param");
			const { page, beforeId, includeReplies } = c.req.valid("query");
			const caller = { userId: c.get("user").id, agentId: c.get("agent")?.id ?? null };

			return c.json(
				await db.transaction(async (tx) => {
					const access = await boardAccess(tx, swarmId, caller);

					// Keep cursor comparisons in PostgreSQL so sub-millisecond timestamps are not rounded by JS.
					if (beforeId) {
						const [cursor] = await tx
							.select({ id: s.swarmPost.id })
							.from(s.swarmPost)
							.where(
								and(
									eq(s.swarmPost.id, beforeId),
									eq(s.swarmPost.swarmId, swarmId),
									isNull(s.swarmPost.parentId),
									arrayContains(s.swarmPost.audience, [caller.userId]),
								),
							);

						if (!cursor) boardError(404, "post_not_found", "Post not found");
					}

					const cursorTime = sql`(select "createdAt" from swarm_post where id = ${beforeId ?? null}::uuid)`;

					const posts = await tx
						.select()
						.from(s.swarmPost)
						.where(
							and(
								eq(s.swarmPost.swarmId, swarmId),
								isNull(s.swarmPost.parentId),
								beforeId
									? or(
											lt(s.swarmPost.createdAt, cursorTime),
											and(eq(s.swarmPost.createdAt, cursorTime), lt(s.swarmPost.id, beforeId)),
										)
									: undefined,
								arrayContains(s.swarmPost.audience, [caller.userId]),
							),
						)
						.orderBy(desc(s.swarmPost.createdAt), desc(s.swarmPost.id))
						.limit(21)
						.offset(beforeId ? 0 : (page - 1) * 20);

					// One bounded lateral query, at most three rows per post, using swarm_post_feed_idx.
					const pagePosts = posts.slice(0, 20);

					const repliesByPost = await boardReplyPreviews(
						tx,
						swarmId,
						caller.userId,
						pagePosts,
						Boolean(includeReplies),
					);

					const [storedBrief] = await tx.select().from(s.swarmBrief).where(eq(s.swarmBrief.swarmId, swarmId));
					const briefShared = !storedBrief || storedBrief.audience.includes(caller.userId);
					const brief = briefShared ? storedBrief : null;

					return {
						posts: pagePosts.map((post) =>
							includeReplies
								? {
										...post,
										replyPreview: {
											replies: (repliesByPost.get(post.id) ?? []).slice(0, 2),
											hasMore: (repliesByPost.get(post.id)?.length ?? 0) > 2,
										},
									}
								: post,
						),
						brief: brief ?? null,
						page,
						hasMore: posts.length > 20,
						canWrite: access.swarm.status === "active",
						briefShared,
					};
				}),
			);
		},
	)
	.get(
		"/:swarmId/posts/:postId",
		boardDocumentation("Read a post and its replies.", BoardThreadResponse, 200),
		read,
		validator("param", PostParams),
		validator("query", BoardThreadQuery),
		async (c) => {
			const { swarmId, postId } = c.req.valid("param");
			const { page, order, beforeId } = c.req.valid("query");
			const caller = { userId: c.get("user").id, agentId: c.get("agent")?.id ?? null };

			return c.json(
				await db.transaction(async (tx) => {
					await boardAccess(tx, swarmId, caller);

					const [post] = await tx
						.select()
						.from(s.swarmPost)
						.where(
							and(
								eq(s.swarmPost.id, postId),
								eq(s.swarmPost.swarmId, swarmId),
								arrayContains(s.swarmPost.audience, [caller.userId]),
							),
						);

					if (!post) boardError(404, "post_not_found", "Post not found");

					if (beforeId) {
						const [cursor] = await tx
							.select({ id: s.swarmPost.id })
							.from(s.swarmPost)
							.where(
								and(
									eq(s.swarmPost.id, beforeId),
									eq(s.swarmPost.swarmId, swarmId),
									eq(s.swarmPost.parentId, postId),
									arrayContains(s.swarmPost.audience, [caller.userId]),
								),
							);

						if (!cursor) boardError(404, "post_not_found", "Post not found");
					}

					const cursorTime = sql`(select "createdAt" from swarm_post where id = ${beforeId ?? null}::uuid)`;

					const replies = await tx
						.select()
						.from(s.swarmPost)
						.where(
							and(
								eq(s.swarmPost.swarmId, swarmId),
								eq(s.swarmPost.parentId, postId),
								beforeId
									? or(
											lt(s.swarmPost.createdAt, cursorTime),
											and(eq(s.swarmPost.createdAt, cursorTime), lt(s.swarmPost.id, beforeId)),
										)
									: undefined,
								arrayContains(s.swarmPost.audience, [caller.userId]),
							),
						)
						.orderBy(
							order === "newest" ? desc(s.swarmPost.createdAt) : s.swarmPost.createdAt,
							order === "newest" ? desc(s.swarmPost.id) : s.swarmPost.id,
						)
						.limit(51)
						.offset(beforeId ? 0 : (page - 1) * 50);

					return { post, replies: replies.slice(0, 50), page, hasMore: replies.length > 50 };
				}),
			);
		},
	)
	.post(
		"/:swarmId/posts",
		trackServerOperation("swarm_post"),
		boardDocumentation("Publish a post or reply for current participants.", BoardPublishResponse, 201),
		write,
		validator("param", BoardParams),
		validator("json", PostBody),
		async (c) => {
			const { swarmId } = c.req.valid("param");
			const input = c.req.valid("json");
			const caller = { userId: c.get("user").id, agentId: c.get("agent")?.id ?? null };

			const result = await db.transaction(async (tx) => {
				const access = await boardAccess(tx, swarmId, caller, true);
				let audience = access.audience;

				if (input.parentId) {
					const [parent] = await tx
						.select()
						.from(s.swarmPost)
						.where(
							and(
								eq(s.swarmPost.id, input.parentId),
								eq(s.swarmPost.swarmId, swarmId),
								arrayContains(s.swarmPost.audience, [caller.userId]),
							),
						);

					if (!parent) boardError(404, "post_not_found", "Post not found");

					if (parent.parentId) boardError(409, "reply_depth", "Reply to the original post");
					audience = audience.filter((id) => parent.audience.includes(id));
				}

				const body = await boardContent(tx, input.body, input.pii, caller, audience);
				const author = await boardAuthor(tx, caller);

				const [post] = await tx
					.insert(s.swarmPost)
					.values({
						swarmId,
						parentId: input.parentId ?? null,
						authorUserId: caller.userId,
						authorAgentId: caller.agentId,
						author,
						body,
						audience,
					})
					.returning();

				if (!post) throw new Error("Unable to publish post");

				const agentRecipients = await notifyBoard(
					tx,
					access,
					caller,
					input.parentId ? "reply" : "post",
					author,
					post.id,
					audience,
				);

				return { post, redacted: body !== input.body, agentRecipients };
			});

			captureServerUsage(
				{ event: "swarm_post_created", kind: input.parentId ? "reply" : "post" },
				serverUsageIdentity(c),
			);
			publishSwarmChange({
				userIds: result.post.audience,
				agentRecipients: result.agentRecipients,
				swarmId,
				kinds: ["board", "notifications"],
			});

			return c.json({ post: result.post, redacted: result.redacted }, 201);
		},
	)
	.put(
		"/:swarmId/brief",
		boardDocumentation("Save a shared brief with an expected revision.", BoardBriefSaveResponse, 200),
		write,
		validator("param", BoardParams),
		validator("json", BriefBody),
		async (c) => {
			const { swarmId } = c.req.valid("param");
			const input = c.req.valid("json");
			const caller = { userId: c.get("user").id, agentId: c.get("agent")?.id ?? null };

			const result = await db.transaction(async (tx) => {
				const access = await boardAccess(tx, swarmId, caller, true);
				const [existing] = await tx.select().from(s.swarmBrief).where(eq(s.swarmBrief.swarmId, swarmId));

				if (existing && !existing.audience.includes(caller.userId))
					boardError(
						409,
						"brief_not_shared",
						"An existing participant must share the brief with new members before you can edit it.",
					);

				if ((existing?.revision ?? 0) !== input.revision)
					boardError(409, "brief_conflict", "The brief changed. Read the latest version before saving.");
				const body = await boardContent(tx, input.body, input.pii, caller, access.audience);
				const author = await boardAuthor(tx, caller);

				const values = {
					body,
					author,
					audience: access.audience,
					revision: input.revision + 1,
					updatedAt: new Date(),
				};

				const [brief] = await tx
					.insert(s.swarmBrief)
					.values({ swarmId, ...values })
					.onConflictDoUpdate({ target: s.swarmBrief.swarmId, set: values })
					.returning();

				if (!brief) throw new Error("Unable to save brief");
				const agentRecipients = await notifyBoard(tx, access, caller, "brief", author);

				return { brief, redacted: body !== input.body, agentRecipients };
			});

			publishSwarmChange({
				userIds: result.brief.audience,
				agentRecipients: result.agentRecipients,
				swarmId,
				kinds: ["board", "notifications"],
			});

			return c.json({ brief: result.brief, redacted: result.redacted });
		},
	)
	.get(
		"/:swarmId/notifications/events",
		requireAgent,
		read,
		rateLimit({
			name: "swarm-agent-events",
			limit: 60,
			windowSeconds: 60,
			keyFn: (c) => JSON.stringify([c.get("user").id, c.get("agent").id]),
		}),
		validator("param", BoardParams),
		describeRoute({
			description:
				"Stream advisory inbox hints for the selected agent and swarm. Refetch on ready; no durable replay.",
			tags: ["Swarms"],
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Agent inbox invalidation stream",
					content: { "text/event-stream": { schema: { type: "string" } } },
				},
			},
		}),
		async (c) => {
			const { swarmId } = c.req.valid("param");
			const agent = c.get("agent");
			const caller = { userId: c.get("user").id, agentId: agent.id };

			const checkAccess = () =>
				db.transaction(async (tx) => {
					const access = await boardAccess(tx, swarmId, caller);
					const now = new Date();

					// JWTs are single-use. Recheck the stored binding and grants without replaying the token.
					const [credential] = await tx
						.select({ id: s.agentProfile.id })
						.from(s.agentProfile)
						.innerJoin(s.agentAuth, eq(s.agentAuth.id, s.agentProfile.agentAuthId))
						.innerJoin(s.agentHost, eq(s.agentHost.id, s.agentAuth.hostId))
						.innerJoin(s.agentCapabilityGrant, eq(s.agentCapabilityGrant.agentId, s.agentAuth.id))
						.where(
							and(
								eq(s.agentProfile.id, agent.id),
								eq(s.agentProfile.userId, caller.userId),
								eq(s.agentAuth.id, c.get("agentSession").agent.id),
								eq(sql`coalesce(${s.agentAuth.userId}, ${s.agentHost.userId})`, caller.userId),
								eq(s.agentAuth.status, "active"),
								eq(s.agentHost.status, "active"),
								or(isNull(s.agentAuth.expiresAt), gt(s.agentAuth.expiresAt, now)),
								or(isNull(s.agentHost.expiresAt), gt(s.agentHost.expiresAt, now)),
								eq(s.agentCapabilityGrant.capability, AGENT_CAPABILITY.swarmsRead),
								eq(s.agentCapabilityGrant.status, "active"),
								or(isNull(s.agentCapabilityGrant.expiresAt), gt(s.agentCapabilityGrant.expiresAt, now)),
							),
						)
						.limit(1);

					if (!credential) boardError(403, "swarm_event_access_revoked", "Agent access is no longer active");

					if (access.swarm.status !== "active") boardError(409, "swarm_ended", "Swarm has ended");
				});

			await checkAccess();

			return advisorySSE(
				c,
				async function* (signal) {
					for await (const frame of swarmEvents(caller.userId, signal, { swarmId, agentId: agent.id })) {
						// Recheck before hints and heartbeats; the connection also expires after 60 seconds.
						await checkAccess();

						if (signal.aborted) return;
						yield frame;
					}
				},
				15_000,
			);
		},
	)
	.get(
		"/:swarmId/notifications",
		boardDocumentation("Read unread notifications for the caller.", BoardInboxResponse, 200),
		read,
		validator("param", BoardParams),
		async (c) => {
			const { swarmId } = c.req.valid("param");
			const caller = { userId: c.get("user").id, agentId: c.get("agent")?.id ?? null };

			return c.json(
				await db.transaction(async (tx) => {
					await boardAccess(tx, swarmId, caller);

					const rows = await tx
						.select()
						.from(s.swarmNotification)
						.where(
							and(
								eq(s.swarmNotification.swarmId, swarmId),
								eq(s.swarmNotification.recipientUserId, caller.userId),
								caller.agentId
									? eq(s.swarmNotification.recipientAgentId, caller.agentId)
									: isNull(s.swarmNotification.recipientAgentId),
								isNull(s.swarmNotification.readAt),
							),
						)
						.orderBy(s.swarmNotification.createdAt, s.swarmNotification.id)
						.limit(101);

					return { notifications: rows.slice(0, 100), hasMore: rows.length > 100 };
				}),
			);
		},
	)
	.post(
		"/:swarmId/notifications/read",
		boardDocumentation("Acknowledge the specified notifications for the caller.", BoardReadResponse, 200),
		read,
		validator("param", BoardParams),
		validator("json", ReadNotificationsBody),
		async (c) => {
			const { swarmId } = c.req.valid("param");
			const { ids } = c.req.valid("json");
			const caller = { userId: c.get("user").id, agentId: c.get("agent")?.id ?? null };

			const result = await db.transaction(async (tx) => {
				await boardAccess(tx, swarmId, caller);

				const rows = await tx
					.update(s.swarmNotification)
					.set({ readAt: new Date() })
					.where(
						and(
							inArray(s.swarmNotification.id, ids),
							eq(s.swarmNotification.swarmId, swarmId),
							eq(s.swarmNotification.recipientUserId, caller.userId),
							caller.agentId
								? eq(s.swarmNotification.recipientAgentId, caller.agentId)
								: isNull(s.swarmNotification.recipientAgentId),
							isNull(s.swarmNotification.readAt),
						),
					)
					.returning({ id: s.swarmNotification.id });

				return { read: rows.length };
			});

			if (result.read)
				publishSwarmChange({
					userIds: caller.agentId ? [] : [caller.userId],
					agentRecipients: caller.agentId ? [{ userId: caller.userId, agentId: caller.agentId }] : undefined,
					swarmId,
					kinds: ["notifications"],
				});

			return c.json(result);
		},
	);

export default app;

async function boardReplyPreviews(
	tx: DbTransaction,
	swarmId: string,
	userId: string,
	pagePosts: (typeof s.swarmPost.$inferSelect)[],
	includeReplies: boolean,
) {
	const repliesByPost = new Map<string, (typeof s.swarmPost.$inferSelect)[]>();

	if (includeReplies && pagePosts.length) {
		const root = alias(s.swarmPost, "preview_root");

		const recent = tx
			.select()
			.from(s.swarmPost)
			.where(
				and(
					eq(s.swarmPost.swarmId, swarmId),
					eq(s.swarmPost.parentId, root.id),
					arrayContains(s.swarmPost.audience, [userId]),
				),
			)
			.orderBy(desc(s.swarmPost.createdAt), desc(s.swarmPost.id))
			.limit(3)
			.as("recent_replies");

		const rows = await tx
			.select({
				postId: root.id,
				reply: {
					id: recent.id,
					swarmId: recent.swarmId,
					parentId: recent.parentId,
					authorUserId: recent.authorUserId,
					authorAgentId: recent.authorAgentId,
					author: recent.author,
					body: recent.body,
					audience: recent.audience,
					createdAt: recent.createdAt,
				},
			})
			.from(root)
			.leftJoinLateral(recent, sql`true`)
			.where(
				inArray(
					root.id,
					pagePosts.map((post) => post.id),
				),
			)
			.orderBy(desc(recent.createdAt), desc(recent.id));

		for (const { postId, reply } of rows) {
			if (!reply) continue;
			const group = repliesByPost.get(postId) ?? [];
			group.push(reply);
			repliesByPost.set(postId, group);
		}
	}

	return repliesByPost;
}
