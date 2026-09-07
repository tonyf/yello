import { db } from "@server/db";
import { conversationSource } from "@server/db/schema";
import { signConversationRecord } from "@server/features/chat/chat-message";
import { matchesRequest, operationKey, requestDigest } from "@server/features/streams/digests";
import { stableUuid } from "@server/features/streams/ids";
import { decodeRecord, type SwarmRecordV2 } from "@server/features/streams/records";
import { appendOperation } from "@server/features/streams/replica";
import {
	assertSourceMode,
	describeSource,
	provisionConversationSource,
	resolveConversationSource,
} from "@server/features/streams/source";
import { createS2Basin } from "@server/infra/s2";
import { compareSeqNum } from "@server/protocol/streams";
import { eq } from "drizzle-orm";
import { type BoardCaller, boardAccess, boardAuthor, boardContent, boardError } from "./board";
import { maybeSnapshotSwarm, type PostEntry, type SwarmState, swarmOperationKey, swarmReplica } from "./replica";

export async function openSwarm(swarmId: string, caller: BoardCaller, write = false) {
	await db.transaction((tx) => boardAccess(tx, swarmId, caller, write));
	const row = await resolveConversationSource("swarm", swarmId);
	assertSourceMode(row, "s2");
	const basin = createS2Basin();
	await provisionConversationSource(row, basin);
	const replica = await swarmReplica(basin, row);
	await replica.fresh();
	const access = await db.transaction((tx) => boardAccess(tx, swarmId, caller, write));
	return { row, basin, replica, access };
}
export type BoardWrite = { clientOperationId: string; body: string } & (
	| { kind: "post"; parentId?: string }
	| { kind: "brief"; revision: number }
);
export async function writeSwarm(swarmId: string, caller: BoardCaller, input: BoardWrite, signal?: AbortSignal) {
	const { row, basin, replica } = await openSwarm(swarmId, caller);
	const source = describeSource(row),
		key = operationKey(input.clientOperationId);
	const request =
		input.kind === "post"
			? { kind: "post", body: input.body, parentId: input.parentId ?? null }
			: { kind: "brief", body: input.body, revision: input.revision };
	const receipt = await db.transaction(async (tx) => {
		// Keep the lifecycle lock through the canonical append. A completed
		// removal/end cannot be followed by a write admitted against old members.
		const access = await boardAccess(tx, swarmId, caller, false, true);
		const [currentSource] = await tx
			.select()
			.from(conversationSource)
			.where(eq(conversationSource.id, row.id))
			.for("share");
		if (!currentSource) throw new Error("Conversation source is unavailable");
		assertSourceMode(currentSource, "s2");
		return appendOperation({
			replica,
			signal,
			lookup: (s) => s.operations.get(swarmOperationKey(caller.userId, caller.agentId, key)),
			matches: (result) => matchesRequest(result, request),
			prepare: async (state) => {
				if (access.swarm.status !== "active") boardError(409, "swarm_ended", "Swarm has ended");
				const prepared = await (async () => {
					const audience = writeAudience(state, caller, input, access.audience);
					const body = await boardContent(tx, input.body, caller, audience);
					const author = await boardAuthor(tx, caller);
					const recipients = [
						...audience.map((userId) => ({ userId, agentId: null as string | null })),
						...access.members
							.filter((m) => audience.includes(m.userId))
							.map((m) => ({ userId: m.userId, agentId: m.agentId })),
					].filter((r) => r.userId !== caller.userId || r.agentId !== caller.agentId);
					return { audience, body, author, recipients };
				})();
				const createdAt = new Date().toISOString(),
					eventId = stableUuid(`${source.generation}:${caller.userId}:${caller.agentId}:${key}`);
				const fields = {
					version: 2 as const,
					source,
					eventId,
					operation: { key, ...requestDigest(request) },
					actor: { userId: caller.userId, agentId: caller.agentId, displayName: prepared.author },
					audience: { userIds: prepared.audience },
					notify: {
						userIds: prepared.recipients.filter((r) => r.agentId === null).map((r) => r.userId),
						agentIds: prepared.recipients.flatMap((r) => (r.agentId ? [r.agentId] : [])),
						recipients: prepared.recipients,
					},
					createdAt,
				};
				const body =
					input.kind === "brief"
						? {
								...fields,
								kind: "swarm.brief.updated" as const,
								payload: {
									brief: {
										swarmId,
										body: prepared.body,
										author: prepared.author,
										audience: prepared.audience,
										revision: input.revision + 1,
										updatedAt: createdAt,
									},
									expectedRevision: input.revision,
									redacted: input.body !== prepared.body,
								},
							}
						: {
								...fields,
								kind: input.parentId ? ("swarm.reply.created" as const) : ("swarm.post.created" as const),
								payload: {
									post: {
										id: eventId,
										swarmId,
										parentId: input.parentId ?? null,
										authorUserId: caller.userId,
										authorAgentId: caller.agentId,
										author: prepared.author,
										body: prepared.body,
										audience: prepared.audience,
										createdAt,
									},
									redacted: input.body !== prepared.body,
								},
							};
				const record: SwarmRecordV2 = { ...body, signature: await signConversationRecord(body) };
				return JSON.stringify(record);
			},
		});
	});
	const stored = (await replica.backend.read(receipt.seqNum, 1, signal))[0];
	if (!stored || stored.seqNum !== receipt.seqNum) throw new Error("Committed swarm operation is unavailable");
	const decoded = decodeRecord(source, stored);
	if (decoded.type !== "swarm") throw new Error("Invalid swarm receipt");
	await maybeSnapshotSwarm(basin, row);
	return decoded.envelope;
}
function writeAudience(state: Readonly<SwarmState>, caller: BoardCaller, input: BoardWrite, audience: string[]) {
	if (input.kind === "brief") {
		if (state.brief && !state.brief.audience.includes(caller.userId))
			boardError(
				409,
				"brief_not_shared",
				"An existing participant must share the brief with new members before you can edit it.",
			);
		if ((state.brief?.revision ?? 0) !== input.revision)
			boardError(409, "brief_conflict", "The brief changed. Read the latest version before saving.");
		return audience;
	}
	if (!input.parentId) return audience;
	const parent = visiblePost(state, input.parentId, caller.userId).post;
	if (parent.parentId) boardError(409, "reply_depth", "Reply to the original post");
	return audience.filter((id) => parent.audience.includes(id));
}
export function visiblePost(state: Readonly<SwarmState>, postId: string, userId: string) {
	const entry = state.posts.get(postId);
	if (!entry || !entry.post.audience.includes(userId)) boardError(404, "post_not_found", "Post not found");
	return entry;
}
function comparePost(a: PostEntry, b: PostEntry) {
	return compareSeqNum(a.seqNum, b.seqNum) || a.index - b.index;
}
export function pagePosts(
	state: Readonly<SwarmState>,
	input: {
		userId: string;
		parentId: string | null;
		page: number;
		beforeId?: string;
		order: "oldest" | "newest";
		limit: number;
	},
) {
	const cursor = input.beforeId ? visiblePost(state, input.beforeId, input.userId) : null;
	if (cursor && cursor.post.parentId !== input.parentId) boardError(404, "post_not_found", "Post not found");
	const rows = state.postsByParent.get(input.parentId) ?? [];
	let skip = cursor ? 0 : (input.page - 1) * input.limit;
	const selected: PostEntry[] = [];
	for (
		let i = input.order === "newest" ? rows.length - 1 : 0;
		input.order === "newest" ? i >= 0 : i < rows.length;
		i += input.order === "newest" ? -1 : 1
	) {
		const entry = rows[i];
		if (!entry || !entry.post.audience.includes(input.userId) || (cursor && comparePost(entry, cursor) >= 0))
			continue;
		if (skip > 0) {
			skip--;
			continue;
		}
		selected.push(entry);
		if (selected.length > input.limit) break;
	}
	return { posts: selected.slice(0, input.limit).map((e) => e.post), hasMore: selected.length > input.limit };
}
