import type { S2Basin } from "@s2-dev/streamstore";
import { db } from "@server/db";
import * as s from "@server/db/schema";
import { s2Backend } from "@server/features/streams/backend";
import { appendImportRecord, chunkImport } from "@server/features/streams/imports";
import { checksum, type SwarmImportEntry } from "@server/features/streams/records";
import type { StreamReplica } from "@server/features/streams/replica";
import {
	describeSource,
	provisionConversationSource,
	resolveConversationSource,
} from "@server/features/streams/source";
import { and, asc, eq } from "drizzle-orm";
import { recipientKey } from "./notifications";
import { createSwarmReplica, type SwarmState } from "./replica";

export async function importLegacySwarm(input: {
	replica: StreamReplica<SwarmState>;
	source: ReturnType<typeof describeSource>;
	importId: string;
	entries: SwarmImportEntry[];
}) {
	const { replica, source, importId } = input;
	const fields = { version: 2 as const, source, importId, createdAt: new Date().toISOString() };
	await appendImportRecord({
		replica,
		exists: (state) => state.barriers.has(importId),
		body: JSON.stringify({ ...fields, kind: "stream.migration.barrier" }),
	});
	const parts = chunkImport(input.entries);
	if (replica.inspect((state) => (state.imports.get(importId)?.size ?? 0) > parts.length))
		throw new Error("Legacy swarm changed during its import");
	for (const [part, entries] of parts.entries()) {
		const existing = replica.inspect((state) => state.imports.get(importId)?.get(part));
		if (existing && checksum(existing.entries) !== checksum(entries))
			throw new Error("Legacy swarm changed during its import");
		await appendImportRecord({
			replica,
			exists: (state) => state.imports.get(importId)?.has(part) === true,
			body: JSON.stringify({ ...fields, kind: "stream.swarm.import.part", part, entries }),
		});
	}
	await appendImportRecord({
		replica,
		exists: (state) => state.completedImports.has(importId),
		body: JSON.stringify({ ...fields, kind: "stream.import.commit", parts: parts.length, checksum: checksum(parts) }),
	});
	const manifest = replica.inspect((state) => state.completedImports.get(importId));
	if (manifest === undefined) throw new Error("Swarm import was not replayed");
	return manifest;
}
/** Import the actual legacy post order and current brief baseline; do not invent prior brief revisions. */
export async function migrateSwarm(basin: S2Basin, swarmId: string) {
	let row = await resolveConversationSource("swarm", swarmId);
	if (row.mode === "s2") return { status: "already_migrated" as const, generation: row.id };
	if (row.mode === "legacy") {
		await db
			.update(s.conversationSource)
			.set({ mode: "migrating", importId: crypto.randomUUID() })
			.where(and(eq(s.conversationSource.id, row.id), eq(s.conversationSource.mode, "legacy")));
		row = await resolveConversationSource("swarm", swarmId);
	}
	if (!row.importId) throw new Error("Migrating source has no import ID");
	await provisionConversationSource(row, basin);
	const source = describeSource(row),
		replica = createSwarmReplica(s2Backend(basin, source), source);
	const posts = await db
		.select()
		.from(s.swarmPost)
		.where(eq(s.swarmPost.swarmId, swarmId))
		.orderBy(asc(s.swarmPost.createdAt), asc(s.swarmPost.id));
	const [brief] = await db.select().from(s.swarmBrief).where(eq(s.swarmBrief.swarmId, swarmId));
	const notifications = await db
		.select()
		.from(s.swarmNotification)
		.where(eq(s.swarmNotification.swarmId, swarmId))
		.orderBy(asc(s.swarmNotification.createdAt), asc(s.swarmNotification.id));
	const entries: SwarmImportEntry[] = posts.map((post) => ({
		type: "post",
		post: { ...post, createdAt: post.createdAt.toISOString() },
	}));
	if (brief) entries.push({ type: "brief", brief: { ...brief, updatedAt: brief.updatedAt.toISOString() } });
	for (const notification of notifications)
		entries.push({
			type: "notification",
			notification: { ...notification, createdAt: notification.createdAt.toISOString(), readAt: null },
		});
	const manifest = await importLegacySwarm({ replica, source, importId: row.importId, entries });
	// These rows preserve explicit historical read actions, not per-message fanout.
	const read = notifications
		.filter((n) => n.readAt !== null)
		.map((n) => ({
			sourceId: row.id,
			notificationId: n.id,
			recipientKey: recipientKey({ userId: n.recipientUserId, agentId: n.recipientAgentId }),
			readAt: n.readAt ?? new Date(),
		}));
	for (let i = 0; i < read.length; i += 100)
		await db
			.insert(s.swarmNotificationRead)
			.values(read.slice(i, i + 100))
			.onConflictDoNothing();
	await db
		.update(s.conversationSource)
		.set({ mode: "s2", importManifestSeqNum: manifest })
		.where(and(eq(s.conversationSource.id, row.id), eq(s.conversationSource.importId, row.importId)));
	return {
		status: "migrated" as const,
		generation: row.id,
		manifest,
		posts: posts.length,
		notifications: notifications.length,
	};
}
