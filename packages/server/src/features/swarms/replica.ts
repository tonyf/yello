import type { S2Basin } from "@s2-dev/streamstore";
import { db } from "@server/db";
import { conversationSource } from "@server/db/schema";
import { type StoredRecord, type StreamBackend, s2Backend } from "@server/features/streams/backend";
import { stableUuid } from "@server/features/streams/ids";
import {
	checksum,
	decodeRecord,
	invalidRecord,
	type SwarmImportPart,
	type SwarmRecordV2,
	verifyRecord,
} from "@server/features/streams/records";
import { type OperationResult, StreamReplica } from "@server/features/streams/replica";
import { restoreSnapshot, writeSnapshot } from "@server/features/streams/snapshots";
import { describeSource, type SourceRow } from "@server/features/streams/source";
import { nextSeqNum, type SeqNum, SeqNumSchema, type SourceDescriptor } from "@server/protocol/streams";
import type { BoardBriefResponse, BoardNotificationResponse, BoardPostResponse } from "@server/schemas/swarm-board";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import { indexNotification, indexNotifications, type NotificationInboxes } from "./notifications";
import { indexPosts } from "./post-index";
import { decodeSwarmState, encodeSwarmState } from "./snapshots";

export type BoardPost = z.infer<typeof BoardPostResponse>;
export type BoardBrief = z.infer<typeof BoardBriefResponse>;
export type BoardNotification = z.infer<typeof BoardNotificationResponse>;
export type PostEntry = { post: BoardPost; seqNum: SeqNum; index: number };
export type SwarmState = {
	operations: Map<string, OperationResult>;
	posts: Map<string, PostEntry>;
	postsByParent: Map<string | null, PostEntry[]>;
	brief: BoardBrief | null;
	notifications: Map<string, BoardNotification>;
	notificationInboxes: NotificationInboxes;
	imports: Map<string, Map<number, SwarmImportPart>>;
	barriers: Set<string>;
	completedImports: Map<string, SeqNum>;
};
export function initialSwarmState(): SwarmState {
	return {
		operations: new Map(),
		posts: new Map(),
		postsByParent: new Map(),
		brief: null,
		notifications: new Map(),
		notificationInboxes: new Map(),
		imports: new Map(),
		barriers: new Set(),
		completedImports: new Map(),
	};
}
export function swarmOperationKey(userId: string, agentId: string | null, key: string) {
	return `${userId}:${agentId ?? "human"}:${key}`;
}
export function applySwarmRecord(source: SourceDescriptor, state: SwarmState, row: StoredRecord): SwarmState {
	const decoded = decodeRecord(source, row);
	if (decoded.type === "control") return state;
	if (decoded.type === "internal") {
		applyInternal(state, source, decoded.record, row.seqNum);
		return state;
	}
	if (decoded.type !== "swarm") return invalidRecord(row.seqNum);
	const record = decoded.envelope;
	if ((record.notify.recipients ?? []).some((recipient) => !record.audience.userIds.includes(recipient.userId)))
		return invalidRecord(row.seqNum);
	const key = swarmOperationKey(record.actor.userId, record.actor.agentId, record.operation.key);
	if (state.operations.has(key)) return invalidRecord(row.seqNum);
	if (record.kind === "swarm.brief.updated") {
		if (
			record.payload.expectedRevision !== (state.brief?.revision ?? 0) ||
			record.payload.brief.revision !== record.payload.expectedRevision + 1
		)
			return invalidRecord(row.seqNum);
		state.brief = record.payload.brief;
	} else {
		const post = record.payload.post;
		if (
			post.id !== record.eventId ||
			post.authorUserId !== record.actor.userId ||
			post.authorAgentId !== record.actor.agentId ||
			(post.parentId === null) !== (record.kind === "swarm.post.created") ||
			checksum(post.audience) !== checksum(record.audience.userIds)
		)
			return invalidRecord(row.seqNum);
		const parent = post.parentId ? state.posts.get(post.parentId)?.post : null;
		if (
			state.posts.has(post.id) ||
			(post.parentId && (!parent || parent.parentId || post.audience.some((id) => !parent.audience.includes(id))))
		)
			return invalidRecord(row.seqNum);
		const entry = { post, seqNum: row.seqNum, index: 0 };
		state.posts.set(post.id, entry);
		const siblings = state.postsByParent.get(post.parentId) ?? [];
		siblings.push(entry);
		state.postsByParent.set(post.parentId, siblings);
	}
	state.operations.set(key, {
		...record.operation,
		eventId: record.eventId,
		seqNum: row.seqNum,
		nextSeqNum: nextSeqNum(row.seqNum),
		timestamp: row.timestamp,
	});
	for (const notification of recordNotifications(record)) {
		state.notifications.set(notification.id, notification);
		indexNotification(state.notificationInboxes, notification);
	}
	return state;
}
export function recordNotifications(record: SwarmRecordV2): BoardNotification[] {
	return (record.notify.recipients ?? []).map((recipient) => ({
		id: stableUuid(
			`${record.source.generation}:${record.eventId}:${recipient.userId}:${recipient.agentId ?? "human"}`,
		),
		swarmId: record.source.id,
		recipientUserId: recipient.userId,
		recipientAgentId: recipient.agentId,
		kind: record.kind === "swarm.brief.updated" ? "brief" : record.kind === "swarm.reply.created" ? "reply" : "post",
		postId: record.kind === "swarm.brief.updated" ? null : record.payload.post.id,
		actor: record.actor.displayName,
		createdAt: record.createdAt,
		readAt: null,
	}));
}
function applyInternal(
	state: SwarmState,
	source: SourceDescriptor,
	record: Extract<ReturnType<typeof decodeRecord>, { type: "internal" }>["record"],
	position: SeqNum,
) {
	if (record.kind === "stream.snapshot" || record.kind === "stream.snapshot.part") return;
	if (record.kind === "stream.migration.barrier") {
		state.barriers.add(record.importId);
		return;
	}
	if (record.kind === "stream.swarm.import.part") {
		const parts = state.imports.get(record.importId) ?? new Map();
		const existing = parts.get(record.part);
		if (existing && checksum(existing.entries) !== checksum(record.entries)) return invalidRecord(position);
		parts.set(record.part, record);
		state.imports.set(record.importId, parts);
		return;
	}
	if (record.kind !== "stream.import.commit") return invalidRecord(position);
	const parts = state.imports.get(record.importId) ?? new Map<number, SwarmImportPart>();
	const ordered = Array.from({ length: record.parts }, (_, i) => parts.get(i));
	if (
		!state.barriers.has(record.importId) ||
		ordered.some((p) => !p) ||
		checksum(ordered.map((p) => p?.entries)) !== record.checksum
	)
		return invalidRecord(position);
	if (state.completedImports.has(record.importId)) return;
	const posts = new Map(state.posts),
		notifications = new Map(state.notifications);
	let brief = state.brief;
	const entries = ordered.flatMap((p) => p?.entries ?? []);
	for (const [index, entry] of entries.entries()) {
		if (entry.type === "post") {
			if (entry.post.swarmId !== source.id || posts.has(entry.post.id)) return invalidRecord(position);
			posts.set(entry.post.id, { post: entry.post, seqNum: position, index });
		} else if (entry.type === "brief") {
			if (entry.brief.swarmId !== source.id || brief) return invalidRecord(position);
			brief = entry.brief;
		} else {
			if (entry.notification.swarmId !== source.id || notifications.has(entry.notification.id))
				return invalidRecord(position);
			notifications.set(entry.notification.id, entry.notification);
		}
	}
	for (const { post } of posts.values())
		if (post.parentId && !posts.has(post.parentId)) return invalidRecord(position);
	state.posts = posts;
	state.postsByParent = indexPosts(posts.values());
	state.notifications = notifications;
	state.notificationInboxes = indexNotifications(notifications.values());
	state.brief = brief;
	state.completedImports.set(record.importId, position);
}
export function createSwarmReplica(
	backend: StreamBackend,
	source: SourceDescriptor,
	state = initialSwarmState(),
	from: SeqNum = "0",
) {
	return new StreamReplica(
		backend,
		state,
		(view, row) => applySwarmRecord(source, view, row),
		from,
		async (row) => {
			await verifyRecord(source, row);
		},
	);
}
const cache = new WeakMap<
	S2Basin,
	Map<
		string,
		{ replica: Promise<StreamReplica<SwarmState>>; touched: number; snapshotAt: number; snapshotPosition: bigint }
	>
>();
export function swarmReplica(basin: S2Basin, row: SourceRow) {
	let replicas = cache.get(basin);
	if (!replicas) {
		replicas = new Map();
		cache.set(basin, replicas);
	}
	let entry = replicas.get(row.id);
	if (!entry) {
		for (const [id, value] of replicas) if (Date.now() - value.touched > 600_000) replicas.delete(id);
		if (replicas.size >= 128) replicas.delete(replicas.keys().next().value as string);
		const source = describeSource(row),
			backend = s2Backend(basin, source);
		entry = {
			replica: restoreSnapshot({ backend, source, hint: row.snapshotSeqNum, decode: decodeSwarmState }).then(
				(value) => createSwarmReplica(backend, source, value?.state, value?.from),
			),
			touched: Date.now(),
			snapshotAt: 0,
			snapshotPosition: BigInt(SeqNumSchema.safeParse(row.snapshotSeqNum).data ?? "0"),
		};
		replicas.set(row.id, entry);
	}
	entry.touched = Date.now();
	return entry.replica;
}
export async function maybeSnapshotSwarm(basin: S2Basin, row: SourceRow) {
	const entry = cache.get(basin)?.get(row.id);
	if (!entry || Date.now() - entry.snapshotAt < 300_000) return;
	const replica = await entry.replica;
	if (BigInt(replica.nextSeqNum) - entry.snapshotPosition < 16n) return;
	entry.snapshotAt = Date.now();
	try {
		const position = await writeSnapshot({ replica, source: describeSource(row), encode: encodeSwarmState });
		if (position === null) return;
		entry.snapshotPosition = BigInt(position);
		await db.update(conversationSource).set({ snapshotSeqNum: position }).where(eq(conversationSource.id, row.id));
	} catch {
		console.warn("Conversation snapshot was deferred", { generation: row.id });
	}
}
