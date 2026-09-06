import type { S2Basin } from "@s2-dev/streamstore";
import { db } from "@server/db";
import { chatMessageDelivery, conversationSource } from "@server/db/schema";
import { s2Backend } from "@server/features/streams/backend";
import { StreamError } from "@server/features/streams/errors";
import { appendImportRecord, chunkImport } from "@server/features/streams/imports";
import { checksum, decodeRecord, type ImportedOperation } from "@server/features/streams/records";
import type { StreamReplica } from "@server/features/streams/replica";
import {
	describeSource,
	provisionConversationSource,
	resolveConversationSource,
} from "@server/features/streams/source";
import { seqNum } from "@server/protocol/streams";
import { and, asc, eq } from "drizzle-orm";
import { canonicalJson, verifyChatMessage } from "./chat-message";
import { type ChatState, createChatReplica } from "./replica";

type LegacyDelivery = typeof chatMessageDelivery.$inferSelect;

/** Every old key is imported, including reservations whose send never reached S2. */
export async function importLegacyChatKeys(input: {
	replica: StreamReplica<ChatState>;
	source: ReturnType<typeof describeSource>;
	importId: string;
	deliveries: LegacyDelivery[];
}) {
	const { replica, source, importId } = input;
	const fields = { version: 2 as const, source, importId, createdAt: new Date().toISOString() };
	await appendImportRecord({
		replica,
		exists: (s) => s.barriers.has(importId),
		body: JSON.stringify({ ...fields, kind: "stream.migration.barrier" }),
	});
	const entries: ImportedOperation[] = [];
	for (const delivery of input.deliveries) entries.push(await importEntry(replica, source, delivery));
	const parts = chunkImport(entries);
	if (replica.inspect((s) => (s.imports.get(importId)?.size ?? 0) > parts.length))
		throw new Error("Legacy import changed after it began");
	for (const [part, operations] of parts.entries()) {
		const existing = replica.inspect((s) => s.imports.get(importId)?.get(part));
		if (existing && checksum(existing.operations) !== checksum(operations))
			throw new StreamError(
				"stream_migration_required",
				"Legacy data changed after the import began. Stop all old writers before retrying.",
				409,
			);
		await appendImportRecord({
			replica,
			exists: (s) => s.imports.get(importId)?.has(part) === true,
			body: JSON.stringify({ ...fields, kind: "stream.import.part", part, operations }),
		});
	}
	await appendImportRecord({
		replica,
		exists: (s) => s.completedImports.has(importId),
		body: JSON.stringify({ ...fields, kind: "stream.import.commit", parts: parts.length, checksum: checksum(parts) }),
	});
	const manifest = replica.inspect((s) => s.completedImports.get(importId));
	if (manifest === undefined) throw new Error("Import manifest was not replayed");
	return { manifest, operations: entries.length, reservations: entries.filter((e) => e.seqNum === null).length };
}
async function importEntry(
	replica: StreamReplica<ChatState>,
	source: ReturnType<typeof describeSource>,
	delivery: LegacyDelivery,
): Promise<ImportedOperation> {
	if (delivery.chatId !== source.id) throw new Error("Legacy delivery belongs to another conversation");
	const base = {
		actorId: delivery.fromAgentId,
		key: `legacy:${delivery.clientMessageKeySha256}`,
		requestDigest: delivery.requestContentSha256,
		digestKeyId: "legacy-sha256",
	};
	const location = delivery.message
		? replica.inspect((s) => s.messages.get(delivery.message?.clientMessageId ?? ""))
		: undefined;
	const position = delivery.append ? seqNum(delivery.append.start.seqNum) : location?.seqNum;
	if (position === undefined) return { ...base, eventId: null, seqNum: null, nextSeqNum: null, timestamp: null };
	const row = (await replica.backend.read(position, 1))[0];
	if (!row || row.seqNum !== position) throw new Error("Legacy receipt points to missing history");
	const record = decodeRecord(source, row);
	if (
		record.type !== "message" ||
		record.message.fromAgentId !== delivery.fromAgentId ||
		!(await verifyChatMessage(record.message))
	)
		throw new Error("Legacy receipt failed message verification");
	if (delivery.message && canonicalJson(record.message) !== canonicalJson(delivery.message))
		throw new Error("Legacy pending send differs from committed history");
	const message = replica.inspect((s) => s.messages.get(record.message.clientMessageId));
	if (!message) throw new Error("Imported message was not replayed");
	return {
		...base,
		eventId: record.message.clientMessageId,
		revealGrantIds: delivery.pendingRevealGrantIds,
		seqNum: message.seqNum,
		nextSeqNum: message.nextSeqNum,
		timestamp: message.timestamp,
	};
}
/** Operators must stop legacy binaries first; no database transaction spans S2 I/O. */
export async function migrateChat(basin: S2Basin, chatId: string) {
	let row = await resolveConversationSource("chat", chatId);
	if (row.mode === "s2") return { status: "already_migrated" as const, generation: row.id };
	if (row.mode === "legacy") {
		await db
			.update(conversationSource)
			.set({ mode: "migrating", importId: crypto.randomUUID() })
			.where(and(eq(conversationSource.id, row.id), eq(conversationSource.mode, "legacy")));
		row = await resolveConversationSource("chat", chatId);
	}
	if (!row.importId) throw new Error("Migrating source has no import ID");
	await provisionConversationSource(row, basin);
	const source = describeSource(row);
	const replica = createChatReplica(s2Backend(basin, source), source);
	// A stable order is part of the resumable manifest contract.
	const deliveries = await db
		.select()
		.from(chatMessageDelivery)
		.where(eq(chatMessageDelivery.chatId, chatId))
		.orderBy(asc(chatMessageDelivery.id));
	const result = await importLegacyChatKeys({ replica, source, importId: row.importId, deliveries });
	await db
		.update(conversationSource)
		.set({ mode: "s2", importManifestSeqNum: result.manifest })
		.where(and(eq(conversationSource.id, row.id), eq(conversationSource.importId, row.importId)));
	return { status: "migrated" as const, generation: row.id, ...result };
}
