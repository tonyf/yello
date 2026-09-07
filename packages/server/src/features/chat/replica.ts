import type { S2Basin } from "@s2-dev/streamstore";
import { db } from "@server/db";
import { conversationSource } from "@server/db/schema";
import { describeChatSource, type SourceRow } from "@server/features/chat/source";
import { type StoredRecord, type StreamBackend, s2Backend } from "@server/features/streams/backend";
import {
	checksum,
	decodeRecord,
	type ImportedOperation,
	type ImportPart,
	invalidRecord,
	verifyRecord,
} from "@server/features/streams/records";
import { type OperationResult, StreamReplica } from "@server/features/streams/replica";
import { restoreSnapshot, writeSnapshot } from "@server/features/streams/snapshots";
import { extractPiiRevealTokenIds } from "@server/protocol/pii";
import { nextSeqNum, type SeqNum, SeqNumSchema, type SourceDescriptor } from "@server/protocol/streams";
import { eq } from "drizzle-orm";
import { decodeChatState, encodeChatState } from "./snapshots";

export type MessageLocation = {
	seqNum: SeqNum;
	nextSeqNum: SeqNum;
	timestamp: string;
	fromAgentId: string;
	toAgentId: string;
	legacy: boolean;
	revealGrantIds: string[];
};
export type GrantProof = MessageLocation & { grantId: string; importId?: string };
export type ChatState = {
	latestVisibleSeqNum: SeqNum | null;
	operations: Map<string, OperationResult>;
	reservations: Map<string, { key: string; requestDigest: string; digestKeyId: string }>;
	barriers: Set<string>;
	messages: Map<string, MessageLocation>;
	grants: Map<string, GrantProof>;
	imports: Map<string, Map<number, ImportPart>>;
	completedImports: Map<string, SeqNum>;
};
export function initialChatState(): ChatState {
	return {
		latestVisibleSeqNum: null,
		operations: new Map(),
		reservations: new Map(),
		barriers: new Set(),
		messages: new Map(),
		grants: new Map(),
		imports: new Map(),
		completedImports: new Map(),
	};
}
export function operationIndexKey(actor: string, key: string) {
	return `${actor}:${key}`;
}

export function applyChatRecord(source: SourceDescriptor, state: ChatState, row: StoredRecord): ChatState {
	const decoded = decodeRecord(source, row);
	if (decoded.type === "message") applyMessage(state, decoded, row);
	else if (decoded.type === "internal") applyInternal(state, decoded.record, row.seqNum);
	if (decoded.type !== "internal" && !row.command) state.latestVisibleSeqNum = row.seqNum;
	return state;
}

function applyMessage(
	state: ChatState,
	{ message, envelope }: Extract<ReturnType<typeof decodeRecord>, { type: "message" }>,
	row: StoredRecord,
) {
	const location: MessageLocation = {
		seqNum: row.seqNum,
		nextSeqNum: nextSeqNum(row.seqNum),
		timestamp: row.timestamp,
		fromAgentId: message.fromAgentId,
		toAgentId: message.toAgentId,
		legacy: envelope === null,
		revealGrantIds: envelope?.payload.revealGrantIds ?? extractPiiRevealTokenIds(message.content),
	};
	const key = envelope ? operationIndexKey(message.fromAgentId, envelope.operation.key) : null;
	if (state.messages.has(message.clientMessageId) || (key && state.operations.has(key))) invalidRecord(row.seqNum);
	state.messages.set(message.clientMessageId, location);
	if (envelope && key) state.operations.set(key, { ...location, ...envelope.operation, eventId: envelope.eventId });
	for (const grantId of location.revealGrantIds) {
		// Prefer explicit v2 proof over a legacy token. Pending legacy ciphertext remains protected.
		if (!state.grants.has(grantId) || !location.legacy) state.grants.set(grantId, { ...location, grantId });
	}
}

type InternalRecord = Extract<ReturnType<typeof decodeRecord>, { type: "internal" }>["record"];
function applyInternal(state: ChatState, record: InternalRecord, position: SeqNum) {
	switch (record.kind) {
		case "stream.migration.barrier":
			state.barriers.add(record.importId);
			return;
		case "stream.import.part":
			applyImportPart(state, record, position);
			return;
		case "stream.import.commit":
			applyImportCommit(state, record, position);
	}
}

function applyImportPart(state: ChatState, record: ImportPart, position: SeqNum) {
	const parts = state.imports.get(record.importId) ?? new Map<number, ImportPart>();
	const existing = parts.get(record.part);
	if (existing && checksum(existing.operations) !== checksum(record.operations)) invalidRecord(position);
	parts.set(record.part, record);
	state.imports.set(record.importId, parts);
}

function applyImportCommit(
	state: ChatState,
	record: Extract<InternalRecord, { kind: "stream.import.commit" }>,
	position: SeqNum,
) {
	const parts = state.imports.get(record.importId) ?? new Map<number, ImportPart>();
	const ordered = Array.from({ length: record.parts }, (_, index) => parts.get(index));
	if (
		!state.barriers.has(record.importId) ||
		ordered.some((p) => !p) ||
		checksum(ordered.map((p) => p?.operations)) !== record.checksum
	)
		invalidRecord(position);
	const entries = ordered.flatMap((p) => p?.operations ?? []);
	const seen = new Set<string>();
	// Validate the complete import before mutating any operation or grant indexes.
	for (const entry of entries) {
		const key = operationIndexKey(entry.actorId, entry.key);
		if (seen.has(key)) invalidRecord(position);
		seen.add(key);
		validateImportedOperation(state, entry, position);
	}
	for (const entry of entries) applyImportedOperation(state, entry, record.importId);
	state.completedImports.set(record.importId, position);
}

function applyImportedOperation(state: ChatState, { actorId, ...operation }: ImportedOperation, importId: string) {
	const key = operationIndexKey(actorId, operation.key);
	if (operation.seqNum === null) {
		state.reservations.set(key, operation);
		return;
	}
	state.operations.set(key, operation);
	const message = state.messages.get(operation.eventId);
	if (message)
		for (const grantId of operation.revealGrantIds ?? [])
			state.grants.set(grantId, { ...message, grantId, importId });
}
function validateImportedOperation(state: ChatState, entry: ImportedOperation, position: string) {
	const key = operationIndexKey(entry.actorId, entry.key);
	const reservation = state.reservations.get(key);
	const prior = state.operations.get(key);
	if (
		reservation &&
		(reservation.requestDigest !== entry.requestDigest || reservation.digestKeyId !== entry.digestKeyId)
	)
		invalidRecord(position);
	if (
		prior &&
		(prior.seqNum !== entry.seqNum ||
			prior.requestDigest !== entry.requestDigest ||
			prior.digestKeyId !== entry.digestKeyId)
	)
		invalidRecord(position);
	if (entry.seqNum === null) return;
	const message = state.messages.get(entry.eventId);
	if (
		!message ||
		message.seqNum !== entry.seqNum ||
		message.fromAgentId !== entry.actorId ||
		entry.nextSeqNum !== message.nextSeqNum ||
		(entry.revealGrantIds ?? []).some((id) => !message.revealGrantIds.includes(id))
	)
		invalidRecord(position);
}

export function createChatReplica(
	backend: StreamBackend,
	source: SourceDescriptor,
	initial = initialChatState(),
	from: SeqNum = "0",
) {
	return new StreamReplica(
		backend,
		initial,
		(state, row) => applyChatRecord(source, state, row),
		from,
		async (row) => {
			await verifyRecord(source, row);
		},
	);
}

type CachedReplica = {
	replica: Promise<StreamReplica<ChatState>>;
	touched: number;
	snapshotAt: number;
	snapshotPosition: bigint;
};
const cache = new WeakMap<S2Basin, Map<string, CachedReplica>>();
export function chatReplica(basin: S2Basin, row: SourceRow) {
	let replicas = cache.get(basin);
	if (!replicas) {
		replicas = new Map();
		cache.set(basin, replicas);
	}
	let entry = replicas.get(row.id);
	if (!entry) {
		for (const [id, value] of replicas) if (Date.now() - value.touched > 600_000) replicas.delete(id);
		if (replicas.size >= 128) replicas.delete(replicas.keys().next().value as string);
		const source = describeChatSource(row);
		const backend = s2Backend(basin, source);
		const replica = restoreSnapshot({ backend, source, hint: row.snapshotSeqNum, decode: decodeChatState }).then(
			(restored) => createChatReplica(backend, source, restored?.state, restored?.from),
		);
		entry = {
			replica,
			touched: Date.now(),
			snapshotAt: 0,
			snapshotPosition: BigInt(SeqNumSchema.safeParse(row.snapshotSeqNum).data ?? "0"),
		};
		replicas.set(row.id, entry);
	}
	entry.touched = Date.now();
	return entry.replica;
}
export async function maybeSnapshotChat(basin: S2Basin, row: SourceRow) {
	const entry = cache.get(basin)?.get(row.id);
	if (!entry || Date.now() - entry.snapshotAt < 300_000) return;
	const replica = await entry.replica;
	if (BigInt(replica.nextSeqNum) - entry.snapshotPosition < 10_000n) return;
	entry.snapshotAt = Date.now();
	try {
		const position = await writeSnapshot({ replica, source: describeChatSource(row), encode: encodeChatState });
		if (position === null) return;
		entry.snapshotPosition = BigInt(position);
		await db.update(conversationSource).set({ snapshotSeqNum: position }).where(eq(conversationSource.id, row.id));
	} catch {
		// A snapshot is optional; a committed send must not fail because its recovery hint did.
		console.warn("Conversation snapshot was deferred", { generation: row.id });
	}
}
