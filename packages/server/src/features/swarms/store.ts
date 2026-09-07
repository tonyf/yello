import { db } from "@server/db";
import { swarmBrief, swarmEvent, swarmPost } from "@server/db/schema";
import { signConversationRecord } from "@server/features/chat/chat-message";
import { matchesRequest, operationKey, requestDigest } from "@server/features/streams/digests";
import { stableUuid } from "@server/features/streams/ids";
import { type SwarmRecordV2, verifyRecord } from "@server/features/streams/records";
import { assertSourceMode, describeSource, resolveConversationSource } from "@server/features/streams/source";
import { seqNum } from "@server/protocol/streams";
import { and, arrayContains, desc, eq } from "drizzle-orm";
import { type BoardCaller, boardAccess, boardAuthor, boardContent, boardError, notifyBoard } from "./board";

export type BoardWrite = { clientOperationId: string; body: string } & (
	| { kind: "post"; parentId?: string }
	| { kind: "brief"; revision: number }
);

/** Board data, inbox notifications, retry receipt, and delivery event commit atomically in PostgreSQL. */
export async function writeSwarm(swarmId: string, caller: BoardCaller, input: BoardWrite, signal?: AbortSignal) {
	return db.transaction(async (tx) => {
		signal?.throwIfAborted();
		// This lock also serializes with membership removal and ending the swarm.
		const access = await boardAccess(tx, swarmId, caller, false, true);
		const sourceRow = await resolveConversationSource("swarm", swarmId, tx);
		assertSourceMode(sourceRow, "postgres");
		const source = describeSource(sourceRow);
		const key = operationKey(input.clientOperationId);
		const request =
			input.kind === "post"
				? { kind: "post", body: input.body, parentId: input.parentId ?? null }
				: { kind: "brief", body: input.body, revision: input.revision };
		const eventId = stableUuid(`${source.generation}:${caller.userId}:${caller.agentId}:${key}`);
		const [existingEvent] = await tx
			.select()
			.from(swarmEvent)
			.where(and(eq(swarmEvent.sourceId, source.generation), eq(swarmEvent.eventId, eventId)));
		if (existingEvent) {
			const decoded = await verifyRecord(source, {
				seqNum: seqNum(existingEvent.seqNum.toString()),
				body: existingEvent.body,
				timestamp: existingEvent.createdAt.toISOString(),
			});
			if (decoded.type !== "swarm") throw new Error("Invalid swarm receipt");
			if (!matchesRequest(decoded.envelope.operation, request))
				boardError(409, "operation_id_conflict", "The operation key was already used with different content.");
			if (!decoded.envelope.audience.userIds.includes(caller.userId))
				boardError(404, "post_not_found", "Post not found");
			return decoded.envelope;
		}
		if (access.swarm.status !== "active") boardError(409, "swarm_ended", "Swarm has ended");
		let audience = access.audience;
		if (input.kind === "brief") {
			const [existing] = await tx.select().from(swarmBrief).where(eq(swarmBrief.swarmId, swarmId));
			if (existing && !existing.audience.includes(caller.userId))
				boardError(
					409,
					"brief_not_shared",
					"An existing participant must share the brief with new members before you can edit it.",
				);
			if ((existing?.revision ?? 0) !== input.revision)
				boardError(409, "brief_conflict", "The brief changed. Read the latest version before saving.");
		} else if (input.parentId) {
			const [parent] = await tx
				.select()
				.from(swarmPost)
				.where(
					and(
						eq(swarmPost.id, input.parentId),
						eq(swarmPost.swarmId, swarmId),
						arrayContains(swarmPost.audience, [caller.userId]),
					),
				);
			if (!parent) boardError(404, "post_not_found", "Post not found");
			if (parent.parentId) boardError(409, "reply_depth", "Reply to the original post");
			audience = audience.filter((id) => parent.audience.includes(id));
		}
		const body = await boardContent(tx, input.body, caller, audience);
		const author = await boardAuthor(tx, caller);
		const recipients = [
			...audience.map((userId) => ({ userId, agentId: null as string | null })),
			...access.members
				.filter((m) => audience.includes(m.userId))
				.map((m) => ({ userId: m.userId, agentId: m.agentId })),
		].filter((r) => r.userId !== caller.userId || r.agentId !== caller.agentId);
		const createdAt = new Date().toISOString();
		const fields = {
			version: 2 as const,
			source,
			eventId,
			operation: { key, ...requestDigest(request) },
			actor: { userId: caller.userId, agentId: caller.agentId, displayName: author },
			audience: { userIds: audience },
			notify: {
				userIds: recipients.filter((r) => r.agentId === null).map((r) => r.userId),
				agentIds: recipients.flatMap((r) => (r.agentId ? [r.agentId] : [])),
				recipients,
			},
			createdAt,
		};
		const unsigned =
			input.kind === "brief"
				? {
						...fields,
						kind: "swarm.brief.updated" as const,
						payload: {
							brief: { swarmId, body, author, audience, revision: input.revision + 1, updatedAt: createdAt },
							expectedRevision: input.revision,
							redacted: body !== input.body,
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
								author,
								body,
								audience,
								createdAt,
							},
							redacted: body !== input.body,
						},
					};
		const record: SwarmRecordV2 = { ...unsigned, signature: await signConversationRecord(unsigned) };
		if (record.kind === "swarm.brief.updated") {
			const values = { ...record.payload.brief, updatedAt: new Date(createdAt) };
			await tx.insert(swarmBrief).values(values).onConflictDoUpdate({ target: swarmBrief.swarmId, set: values });
		} else {
			await tx.insert(swarmPost).values({ ...record.payload.post, createdAt: new Date(createdAt) });
		}
		await notifyBoard(
			tx,
			access,
			caller,
			input.kind === "brief" ? "brief" : input.parentId ? "reply" : "post",
			author,
			input.kind === "post" ? eventId : null,
			audience,
		);
		// The swarm row lock orders committed events; rolled-back transactions consume no positions.
		const [last] = await tx
			.select({ seqNum: swarmEvent.seqNum })
			.from(swarmEvent)
			.where(eq(swarmEvent.sourceId, source.generation))
			.orderBy(desc(swarmEvent.seqNum))
			.limit(1);
		await tx.insert(swarmEvent).values({
			sourceId: source.generation,
			seqNum: last ? last.seqNum + 1n : 0n,
			eventId,
			body: JSON.stringify(record),
			createdAt: new Date(createdAt),
		});
		signal?.throwIfAborted();
		return record;
	});
}
