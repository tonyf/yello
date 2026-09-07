import { createHash } from "node:crypto";
import { verifyConversationRecord } from "@server/features/chat/chat-message";
import { ChatControlRecordV1Schema, type ChatMessage, ChatMessageSchema } from "@server/protocol/chat";
import { SeqNumSchema, type SourceDescriptor, SourceDescriptorSchema, sameSource } from "@server/protocol/streams";
import { BoardBriefResponse, BoardNotificationResponse, BoardPostResponse } from "@server/schemas/swarm-board";
import { z } from "zod";
import type { StoredRecord } from "./backend";
import { canonicalJson } from "./canonical";
import { StreamError } from "./errors";

export const OperationSchema = z.object({
	key: z.string().min(1),
	requestDigest: z.string().min(1),
	digestKeyId: z.string().min(1),
});
export const ActorSchema = z.object({ userId: z.uuid(), agentId: z.uuid().nullable(), displayName: z.string() });
export const EnvelopeFields = {
	version: z.literal(2),
	source: SourceDescriptorSchema,
	eventId: z.string().min(1),
	operation: OperationSchema,
	actor: ActorSchema,
	audience: z.object({ userIds: z.array(z.uuid()), agentIds: z.array(z.uuid()).optional() }),
	notify: z.object({
		userIds: z.array(z.uuid()),
		agentIds: z.array(z.uuid()),
		recipients: z.array(z.object({ userId: z.uuid(), agentId: z.uuid().nullable() })).optional(),
	}),
	createdAt: z.iso.datetime({ offset: true }),
	signature: z.object({ kid: z.string(), alg: z.literal("ES256"), value: z.string(), createdAt: z.string() }),
};
export const ChatRecordV2Schema = z.object({
	...EnvelopeFields,
	kind: z.literal("chat.message"),
	payload: z.object({ message: ChatMessageSchema, revealGrantIds: z.array(z.uuid()) }),
});
export type ChatRecordV2 = z.infer<typeof ChatRecordV2Schema>;

const ImportedFields = {
	actorId: z.uuid(),
	revealGrantIds: z.array(z.uuid()).optional(),
	key: z.string(),
	requestDigest: z.string(),
	digestKeyId: z.string(),
};
export const SwarmRecordV2Schema = z.discriminatedUnion("kind", [
	z.object({
		...EnvelopeFields,
		kind: z.enum(["swarm.post.created", "swarm.reply.created"]),
		payload: z.object({ post: BoardPostResponse, redacted: z.boolean() }),
	}),
	z.object({
		...EnvelopeFields,
		kind: z.literal("swarm.brief.updated"),
		payload: z.object({
			brief: BoardBriefResponse,
			expectedRevision: z.number().int().nonnegative(),
			redacted: z.boolean(),
		}),
	}),
]);
export type SwarmRecordV2 = z.infer<typeof SwarmRecordV2Schema>;
export const SwarmImportEntrySchema = z.discriminatedUnion("type", [
	z.object({ type: z.literal("post"), post: BoardPostResponse }),
	z.object({ type: z.literal("brief"), brief: BoardBriefResponse }),
	z.object({ type: z.literal("notification"), notification: BoardNotificationResponse }),
]);
export type SwarmImportEntry = z.infer<typeof SwarmImportEntrySchema>;
export const ImportedOperationSchema = z.union([
	z.object({
		...ImportedFields,
		eventId: z.string(),
		seqNum: SeqNumSchema,
		nextSeqNum: SeqNumSchema,
		timestamp: z.iso.datetime({ offset: true }),
	}),
	z.object({ ...ImportedFields, eventId: z.null(), seqNum: z.null(), nextSeqNum: z.null(), timestamp: z.null() }),
]);
export type ImportedOperation = z.infer<typeof ImportedOperationSchema>;
const InternalFields = {
	version: z.literal(2),
	source: SourceDescriptorSchema,
	createdAt: z.iso.datetime({ offset: true }),
};
export const ImportPartSchema = z.object({
	...InternalFields,
	kind: z.literal("stream.import.part"),
	importId: z.uuid(),
	part: z.number().int().nonnegative(),
	operations: z.array(ImportedOperationSchema),
});
export const ImportCommitSchema = z.object({
	...InternalFields,
	kind: z.literal("stream.import.commit"),
	importId: z.uuid(),
	parts: z.number().int().nonnegative(),
	checksum: z.string(),
});
export const BarrierSchema = z.object({
	...InternalFields,
	kind: z.literal("stream.migration.barrier"),
	importId: z.uuid(),
});
export const SnapshotPartSchema = z.object({
	...InternalFields,
	kind: z.literal("stream.snapshot.part"),
	snapshotId: z.uuid(),
	part: z.number().int().nonnegative(),
	data: z.string(),
});
export const SnapshotSchema = z.object({
	...InternalFields,
	kind: z.literal("stream.snapshot"),
	coversBefore: SeqNumSchema,
	state: z.unknown(),
	parts: z.object({ snapshotId: z.uuid(), count: z.number().int().min(1).max(2048) }).optional(),
	checksum: z.string(),
});
export const SwarmImportPartSchema = z.object({
	...InternalFields,
	kind: z.literal("stream.swarm.import.part"),
	importId: z.uuid(),
	part: z.number().int().nonnegative(),
	entries: z.array(SwarmImportEntrySchema),
});
export type SwarmImportPart = z.infer<typeof SwarmImportPartSchema>;
export type ImportPart = z.infer<typeof ImportPartSchema>;
export type ImportCommit = z.infer<typeof ImportCommitSchema>;
export type SnapshotRecord = z.infer<typeof SnapshotSchema>;
const InternalSchema = z.discriminatedUnion("kind", [
	ImportPartSchema,
	SwarmImportPartSchema,
	ImportCommitSchema,
	BarrierSchema,
	SnapshotSchema,
	SnapshotPartSchema,
]);

export type DecodedRecord =
	| { type: "message"; message: ChatMessage; envelope: ChatRecordV2 | null }
	| { type: "swarm"; envelope: SwarmRecordV2 }
	| { type: "control" }
	| { type: "internal"; record: z.infer<typeof InternalSchema> };

export function decodeRecord(source: SourceDescriptor, row: StoredRecord): DecodedRecord {
	if (row.command) return { type: "control" };
	let raw: unknown;
	try {
		raw = JSON.parse(row.body);
	} catch {
		return invalidRecord(row.seqNum);
	}
	const value = raw as { version?: unknown; kind?: unknown } | null;
	if (value?.version !== undefined) {
		if (value.version !== 2) return invalidRecord(row.seqNum);
		const message = ChatRecordV2Schema.safeParse(raw);
		if (message.success) {
			const r = message.data;
			if (
				!sameSource(source, r.source) ||
				source.kind !== "chat" ||
				r.payload.message.chatId !== source.id ||
				r.eventId !== r.payload.message.clientMessageId ||
				r.actor.agentId !== r.payload.message.fromAgentId
			)
				return invalidRecord(row.seqNum);
			return { type: "message", message: r.payload.message, envelope: r };
		}
		const swarm = SwarmRecordV2Schema.safeParse(raw);
		if (swarm.success) {
			const r = swarm.data;
			const id = r.kind === "swarm.brief.updated" ? r.payload.brief.swarmId : r.payload.post.swarmId;
			if (!sameSource(source, r.source) || source.kind !== "swarm" || id !== source.id)
				return invalidRecord(row.seqNum);
			return { type: "swarm", envelope: r };
		}
		const internal = InternalSchema.safeParse(raw);
		if (
			internal.success &&
			sameSource(source, internal.data.source) &&
			!(source.kind === "chat" && internal.data.kind === "stream.swarm.import.part")
		)
			return { type: "internal", record: internal.data };
		return invalidRecord(row.seqNum);
	}
	const message = ChatMessageSchema.safeParse(raw);
	if (message.success && source.kind === "chat" && message.data.chatId === source.id)
		return { type: "message", message: message.data, envelope: null };
	const control = ChatControlRecordV1Schema.safeParse(raw);
	if (control.success && source.kind === "chat" && control.data.chatId === source.id) return { type: "control" };
	return invalidRecord(row.seqNum);
}
export function invalidRecord(position: string): never {
	throw new StreamError(
		"stream_format_error",
		"Unknown or invalid conversation record. Upgrade or repair before advancing.",
		409,
		{ seqNum: position },
	);
}
export function checksum(value: unknown) {
	return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

/** Compatibility reads expose domain content and cursor-only controls, never private import/snapshot indexes. */
export async function verifyRecord(source: SourceDescriptor, row: StoredRecord) {
	const record = decodeRecord(source, row);
	if ((record.type === "message" || record.type === "swarm") && record.envelope) {
		try {
			if (!(await verifyConversationRecord(record.envelope))) invalidRecord(row.seqNum);
		} catch {
			invalidRecord(row.seqNum);
		}
	}
	return record;
}

export async function publicChatBody(source: SourceDescriptor, row: StoredRecord): Promise<string> {
	const record = await verifyRecord(source, row);
	if (record.type === "message") return JSON.stringify(record.message);
	if (record.type === "control" && !row.command) return row.body;
	return JSON.stringify({
		v: 1,
		type: "chat.control",
		event: "stream.checkpoint",
		chatId: source.id,
		senderAgentId: "",
		refId: null,
		createdAt: row.timestamp,
	});
}
