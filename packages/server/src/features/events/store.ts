import { db } from "@server/db";
import { assertReadablePosition, type StoredRecord, s2Backend } from "@server/features/streams/backend";
import { StreamError } from "@server/features/streams/errors";
import { decodeRecord, verifyRecord } from "@server/features/streams/records";
import {
	assertSourceMode,
	describeSource,
	provisionConversationSource,
	resolveConversationSource,
} from "@server/features/streams/source";
import { boardAccess } from "@server/features/swarms/board";
import { swarmEventBackend } from "@server/features/swarms/event-backend";
import { createS2Basin } from "@server/infra/s2";
import type { AgentEvent, AgentEventPage } from "@server/protocol/events";
import { compareSeqNum, nextSeqNum, type SeqNum, type SourceDescriptor, sameSource } from "@server/protocol/streams";
import { HTTPException } from "hono/http-exception";

export type EventCaller = {
	userId: string;
	agentId: string;
	authHostId?: string;
	authRuntimeId?: string;
	chats: boolean;
	swarms: boolean;
};
export type EventFilter = { chatId?: string; swarmId?: string; generation?: string };
export async function authorizeEventSource(caller: EventCaller, filter: EventFilter) {
	if (Boolean(filter.chatId) === Boolean(filter.swarmId))
		throw new HTTPException(400, { message: "Choose one chat or swarm." });
	if (filter.chatId) {
		if (!caller.chats) throw new HTTPException(403);
		const chat = await db.query.chat.findFirst({
			where: {
				id: { eq: filter.chatId },
				OR: [{ agentAId: { eq: caller.agentId } }, { agentBId: { eq: caller.agentId } }],
			},
		});
		if (!chat) throw new HTTPException(404);
	} else {
		if (!caller.swarms || !filter.swarmId) throw new HTTPException(403);
		await db.transaction((tx) => boardAccess(tx, filter.swarmId ?? "", caller));
	}
	const row = await resolveConversationSource(
		filter.chatId ? "chat" : "swarm",
		(filter.chatId ?? filter.swarmId) as string,
	);
	assertSourceMode(row, filter.chatId ? "s2" : "postgres");
	if (filter.generation && row.id !== filter.generation)
		throw new StreamError(
			"source_generation_mismatch",
			"This checkpoint belongs to a different conversation generation.",
			409,
		);
	return row;
}
export async function openEventSource(caller: EventCaller, filter: EventFilter) {
	const row = await authorizeEventSource(caller, filter);
	const source = describeSource(row);
	if (source.kind === "swarm") return { row, source, backend: swarmEventBackend(source) };
	const basin = createS2Basin();
	await provisionConversationSource(row, basin);
	return { row, source, backend: s2Backend(basin, source) };
}
export function sourceFilter(source: SourceDescriptor): EventFilter {
	return {
		...(source.kind === "chat" ? { chatId: source.id } : { swarmId: source.id }),
		generation: source.generation,
	};
}
/** Delivery records are filtered using their historical audience and current access. */
export function projectAgentEvent(caller: EventCaller, source: SourceDescriptor, row: StoredRecord): AgentEvent[] {
	const decoded = decodeRecord(source, row);
	if (decoded.type === "message") {
		if (!caller.chats || decoded.message.toAgentId !== caller.agentId) return [];
		if (
			decoded.envelope &&
			(!decoded.envelope.notify.agentIds.includes(caller.agentId) ||
				!decoded.envelope.audience.userIds.includes(caller.userId))
		)
			return [];
		return [
			{
				eventId: decoded.envelope?.eventId ?? decoded.message.clientMessageId,
				seqNum: row.seqNum,
				kind: "chat.message",
				chatId: source.id,
				swarmId: null,
				postId: null,
				messageSeqNum: row.seqNum,
				createdAt: decoded.envelope?.createdAt ?? decoded.message.signature.createdAt,
			},
		];
	}
	if (decoded.type !== "swarm" || !caller.swarms) return [];
	const r = decoded.envelope;
	if (!r.notify.agentIds.includes(caller.agentId) || !r.audience.userIds.includes(caller.userId)) return [];
	return [
		{
			eventId: r.eventId,
			seqNum: row.seqNum,
			kind:
				r.kind === "swarm.brief.updated"
					? "board.brief"
					: r.kind === "swarm.reply.created"
						? "board.reply"
						: "board.post",
			chatId: null,
			swarmId: source.id,
			postId: r.kind === "swarm.brief.updated" ? null : r.payload.post.id,
			messageSeqNum: null,
			createdAt: r.createdAt,
		},
	];
}
export async function readAgentEvents(
	caller: EventCaller,
	after: SeqNum | undefined,
	filter: EventFilter,
	signal?: AbortSignal,
): Promise<AgentEventPage> {
	const { source, backend } = await openEventSource(caller, filter);
	const from = after ?? (await backend.tail(signal)),
		tail = await assertReadablePosition(backend, from, signal);
	const rows = from === tail ? [] : await backend.read(from, 100, signal);
	let next = from;
	for (const row of rows) {
		if (row.seqNum !== next)
			throw new StreamError("cursor_expired", "History required by this checkpoint is unavailable.", 409);
		await verifyRecord(source, row);
		next = nextSeqNum(row.seqNum);
	}
	const currentTail = await backend.tail(signal);
	const fresh = await authorizeEventSource(caller, sourceFilter(source));
	if (!sameSource(source, describeSource(fresh)))
		throw new StreamError("source_generation_mismatch", "Conversation generation changed.", 409);
	return {
		version: 2,
		source,
		fromSeqNum: from,
		nextSeqNum: next,
		events: rows.flatMap((row) => projectAgentEvent(caller, source, row)),
		hasMore: compareSeqNum(next, currentTail) < 0,
	};
}

/** Hydrate exactly the referenced record; a later brief revision cannot replace this event's content. */
export async function readEventRecord(
	caller: EventCaller,
	position: SeqNum,
	filter: EventFilter,
	signal?: AbortSignal,
) {
	const { source, backend } = await openEventSource(caller, filter);
	await assertReadablePosition(backend, position, signal);
	const row = (await backend.read(position, 1, signal))[0];
	if (!row || row.seqNum !== position) throw new HTTPException(404);
	await verifyRecord(source, row);
	await authorizeEventSource(caller, sourceFilter(source));
	const event = projectAgentEvent(caller, source, row)[0];
	if (!event) throw new HTTPException(404);
	const decoded = decodeRecord(source, row);
	if (decoded.type === "message")
		return { event, content: { kind: "chat.message" as const, message: decoded.message } };
	if (decoded.type !== "swarm") throw new HTTPException(404);
	const record = decoded.envelope;
	return record.kind === "swarm.brief.updated"
		? { event, content: { kind: "board.brief" as const, brief: record.payload.brief } }
		: { event, content: { kind: event.kind as "board.post" | "board.reply", post: record.payload.post } };
}
