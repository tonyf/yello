import { z } from "zod";
export const BoardParams = z.object({ swarmId: z.uuid() });
export const PostParams = BoardParams.extend({ postId: z.uuid() });
export const BoardQuery = z.object({ page: z.coerce.number().int().min(1).max(10000).default(1) });
export const BoardFeedQuery = BoardQuery.extend({
	beforeId: z.uuid().optional(),
	includeReplies: z.enum(["true"]).optional(),
});
export const BoardThreadQuery = BoardQuery.extend({
	order: z.enum(["oldest", "newest"]).default("oldest"),
	beforeId: z.uuid().optional(),
}).refine((query) => !query.beforeId || query.order === "newest", { message: "Reply cursors require newest order" });
export const PostBody = z.object({
	clientOperationId: z
		.string()
		.min(1)
		.max(200)
		.default(() => crypto.randomUUID()),
	body: z.string().trim().min(1).max(20000),
	parentId: z.uuid().optional(),
});
export const BriefBody = z.object({
	clientOperationId: z
		.string()
		.min(1)
		.max(200)
		.default(() => crypto.randomUUID()),
	body: z.string().trim().max(20000),
	revision: z.number().int().min(0),
});
export const ReadNotificationsBody = z.object({ ids: z.array(z.uuid()).min(1).max(100) });

const Timestamp = z.iso.datetime({ offset: true });
export const BoardPostResponse = z.strictObject({
	id: z.uuid(),
	swarmId: z.uuid(),
	parentId: z.uuid().nullable(),
	authorUserId: z.uuid().nullable(),
	authorAgentId: z.uuid().nullable(),
	author: z.string(),
	body: z.string(),
	audience: z.array(z.uuid()),
	createdAt: Timestamp,
});
export const BoardBriefResponse = z.strictObject({
	swarmId: z.uuid(),
	body: z.string(),
	revision: z.number().int(),
	author: z.string(),
	audience: z.array(z.uuid()),
	updatedAt: Timestamp,
});
export const BoardResponse = z.strictObject({
	posts: z.array(
		BoardPostResponse.extend({
			replyPreview: z.object({ replies: z.array(BoardPostResponse), hasMore: z.boolean() }).optional(),
		}),
	),
	brief: BoardBriefResponse.nullable(),
	page: z.number().int(),
	hasMore: z.boolean(),
	canWrite: z.boolean(),
	briefShared: z.boolean(),
});
export const BoardThreadResponse = z.strictObject({
	post: BoardPostResponse,
	replies: z.array(BoardPostResponse),
	page: z.number().int(),
	hasMore: z.boolean(),
});
export const BoardPublishResponse = z.strictObject({ post: BoardPostResponse, redacted: z.boolean() });
export const BoardBriefSaveResponse = z.strictObject({ brief: BoardBriefResponse, redacted: z.boolean() });
export const BoardNotificationResponse = z.strictObject({
	id: z.uuid(),
	swarmId: z.uuid(),
	recipientUserId: z.uuid(),
	recipientAgentId: z.uuid().nullable(),
	kind: z.enum(["post", "reply", "brief", "invitation"]),
	postId: z.uuid().nullable(),
	actor: z.string(),
	createdAt: Timestamp,
	readAt: Timestamp.nullable(),
});
export const BoardInboxResponse = z.strictObject({
	notifications: z.array(BoardNotificationResponse),
	hasMore: z.boolean(),
});
export const BoardReadResponse = z.strictObject({ read: z.number().int() });
export const BoardErrorResponse = z.object({ error: z.string(), message: z.string() });
