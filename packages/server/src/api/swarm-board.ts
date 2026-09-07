import { db } from "@server/db";
import * as s from "@server/db/schema";
import { AGENT_CAPABILITY } from "@server/features/agents/capabilities";
import { type AuthenticatedAuthType, requireAgentCapability, requireAuth } from "@server/features/auth";
import { readNotificationInbox, recipientKey } from "@server/features/swarms/notifications";
import { openSwarm, pagePosts, visiblePost, writeSwarm } from "@server/features/swarms/store";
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
import { and, eq, inArray } from "drizzle-orm";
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
		boardDocumentation("Read the private swarm board and shared brief.", BoardResponse),
		read,
		validator("param", BoardParams),
		validator("query", BoardFeedQuery),
		async (c) => {
			const { swarmId } = c.req.valid("param"),
				query = c.req.valid("query");
			const caller = { userId: c.get("user").id, agentId: c.get("agent")?.id ?? null };
			const { replica, access } = await openSwarm(swarmId, caller);
			return c.json(
				replica.inspect((state) => {
					const page = pagePosts(state, {
						...query,
						userId: caller.userId,
						parentId: null,
						order: "newest",
						limit: 20,
					});
					const posts = page.posts.map((post) =>
						query.includeReplies
							? {
									...post,
									replyPreview: (() => {
										const p = pagePosts(state, {
											userId: caller.userId,
											parentId: post.id,
											page: 1,
											order: "newest",
											limit: 2,
										});
										return { replies: p.posts, hasMore: p.hasMore };
									})(),
								}
							: post,
					);
					const briefShared = !state.brief || state.brief.audience.includes(caller.userId);
					return {
						posts,
						brief: briefShared ? state.brief : null,
						page: query.page,
						hasMore: page.hasMore,
						canWrite: access.swarm.status === "active",
						briefShared,
					};
				}),
			);
		},
	)
	.get(
		"/:swarmId/posts/:postId",
		boardDocumentation("Read a post and its replies.", BoardThreadResponse),
		read,
		validator("param", PostParams),
		validator("query", BoardThreadQuery),
		async (c) => {
			const { swarmId, postId } = c.req.valid("param"),
				query = c.req.valid("query");
			const caller = { userId: c.get("user").id, agentId: c.get("agent")?.id ?? null };
			const { replica } = await openSwarm(swarmId, caller);
			return c.json(
				replica.inspect((state) => {
					const post = visiblePost(state, postId, caller.userId).post;
					const page = pagePosts(state, { ...query, userId: caller.userId, parentId: postId, limit: 50 });
					return { post, replies: page.posts, page: query.page, hasMore: page.hasMore };
				}),
			);
		},
	)
	.post(
		"/:swarmId/posts",
		boardDocumentation("Publish an idempotent post or reply for current participants.", BoardPublishResponse, 201),
		write,
		validator("param", BoardParams),
		validator("json", PostBody),
		async (c) => {
			const { swarmId } = c.req.valid("param"),
				input = c.req.valid("json");
			const record = await writeSwarm(
				swarmId,
				{ userId: c.get("user").id, agentId: c.get("agent")?.id ?? null },
				{ kind: "post", ...input },
				c.req.raw.signal,
			);
			if (record.kind === "swarm.brief.updated") throw new Error("Unexpected operation kind");
			return c.json(record.payload, 201);
		},
	)
	.put(
		"/:swarmId/brief",
		boardDocumentation("Save an idempotent brief revision.", BoardBriefSaveResponse),
		write,
		validator("param", BoardParams),
		validator("json", BriefBody),
		async (c) => {
			const { swarmId } = c.req.valid("param"),
				input = c.req.valid("json");
			const record = await writeSwarm(
				swarmId,
				{ userId: c.get("user").id, agentId: c.get("agent")?.id ?? null },
				{ kind: "brief", ...input },
				c.req.raw.signal,
			);
			if (record.kind !== "swarm.brief.updated") throw new Error("Unexpected operation kind");
			return c.json({ brief: record.payload.brief, redacted: record.payload.redacted });
		},
	)
	.get(
		"/:swarmId/notifications",
		boardDocumentation("Read unread notifications for the caller.", BoardInboxResponse),
		read,
		validator("param", BoardParams),
		async (c) => {
			const { swarmId } = c.req.valid("param"),
				caller = { userId: c.get("user").id, agentId: c.get("agent")?.id ?? null };
			const { row, replica } = await openSwarm(swarmId, caller);
			const inbox = replica.inspect((state) => state.notificationInboxes.get(recipientKey(caller)));
			const notifications = await readNotificationInbox(inbox, async (ids) => {
				const dismissals = await db
					.select({ id: s.swarmNotificationRead.notificationId })
					.from(s.swarmNotificationRead)
					.where(
						and(
							eq(s.swarmNotificationRead.sourceId, row.id),
							eq(s.swarmNotificationRead.recipientKey, recipientKey(caller)),
							inArray(s.swarmNotificationRead.notificationId, ids),
						),
					);
				return new Set(dismissals.map((d) => d.id));
			});
			return c.json({ notifications: notifications.slice(0, 100), hasMore: notifications.length > 100 });
		},
	)
	.post(
		"/:swarmId/notifications/read",
		boardDocumentation("Acknowledge the specified notifications for the caller.", BoardReadResponse),
		read,
		validator("param", BoardParams),
		validator("json", ReadNotificationsBody),
		async (c) => {
			const { swarmId } = c.req.valid("param"),
				{ ids } = c.req.valid("json"),
				caller = { userId: c.get("user").id, agentId: c.get("agent")?.id ?? null };
			const { row, replica } = await openSwarm(swarmId, caller);
			const notifications = replica.inspect((state) =>
				[...new Set(ids)].filter((id) => {
					const n = state.notifications.get(id);
					return n?.recipientUserId === caller.userId && n.recipientAgentId === caller.agentId;
				}),
			);
			if (!notifications.length) return c.json({ read: 0 });
			const rows = await db
				.insert(s.swarmNotificationRead)
				.values(
					notifications.map((notificationId) => ({
						sourceId: row.id,
						recipientKey: recipientKey(caller),
						notificationId,
					})),
				)
				.onConflictDoNothing()
				.returning({ id: s.swarmNotificationRead.id });
			return c.json({ read: rows.length });
		},
	);
export default app;
