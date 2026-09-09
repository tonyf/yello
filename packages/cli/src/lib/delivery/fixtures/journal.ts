import { Database } from "bun:sqlite";
import { afterEach } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeliveryBatch } from "@yellobook/server/delivery-protocol";
import { ID_BYTES } from "../constants";
import { DeliveryDatabase } from "../database";
import { Journal } from "../journal";
import { processIdentity } from "../process-identity";
import type { Attempt, Fences, ReceiverRow, Transition } from "../types";

export const chatId = "20000000-0000-4000-8000-000000000001";
export const otherChat = "20000000-0000-4000-8000-000000000002";
export const identityId = "30000000-0000-4000-8000-000000000001";
export const runtimeId = "30000000-0000-4000-8000-000000000002";
export const generation = "2026-09-07T00:00:00.000Z";
export const deadline = () => performance.now() + 10000;
const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});
export function fixture() {
	const configDir = mkdtempSync(join(tmpdir(), "yello-v3-journal-"));
	cleanup.push(() => rmSync(configDir, { recursive: true, force: true }));
	const database = DeliveryDatabase.open({ mode: "write", configDir });
	database.transaction(deadline(), () => null);
	cleanup.push(() => database.close());
	const raw = new Database(join(configDir, "delivery", "journal.sqlite"));
	cleanup.push(() => raw.close());
	return { journal: new Journal(database), raw, database, configDir };
}
export function selected(j: Journal, context = "codex:one", target: Partial<Transition["target"]> = {}) {
	const transition: Transition = {
		id: randomBytes(ID_BYTES).toString("hex"),
		kind: "identity",
		sourceRevision: null,
		sourceReceiverId: null,
		startedAt: 1,
		target: {
			serverUrl: "https://yello.test",
			identityId,
			runtimeId,
			handle: "owner/agent",
			preference: "auto",
			endpoint: { harness: "codex", threadId: context.split(":")[1] ?? context, socketPath: null },
			replay: false,
			...target,
		},
	};
	j.enter(context, transition, deadline());
	const result = j.finalize(context, transition.id, null, 2, deadline());
	if (!result?.assignment?.receiver_id) throw new Error("Expected a native assignment");
	return j.receiver(result.assignment.receiver_id, deadline());
}
export function transition(
	j: Journal,
	r: ReceiverRow,
	kind: Transition["kind"],
	target: Partial<Transition["target"]>,
) {
	const current = j.assignment(r.context_key, deadline());
	if (!current) throw new Error("Expected assignment");
	return {
		id: randomBytes(ID_BYTES).toString("hex"),
		kind,
		sourceRevision: current.revision,
		sourceReceiverId: current.receiver_id,
		startedAt: 10,
		target: {
			serverUrl: r.server_url,
			identityId: r.identity_id,
			runtimeId: r.runtime_id,
			handle: r.handle,
			preference: current.preference,
			endpoint: r.endpoint,
			replay: false,
			...target,
		},
	} satisfies Transition;
}
export function fences(r: ReceiverRow): Fences {
	return {
		assignmentRevision: r.assignment_revision,
		endpointEpoch: r.endpoint_epoch,
		routeRevision: r.route_revision,
	};
}
export function attempt(j: Journal, r: ReceiverRow): Attempt {
	const lock = j.acquireEndpoint(r.id, r.assignment_revision, "worker", 3, deadline());
	return {
		...fences(r),
		owner: lock.owner,
		attemptId: randomBytes(ID_BYTES).toString("hex"),
		requested: [],
		staged: new Map(),
	};
}
export function baseline(j: Journal, r: ReceiverRow, a: Attempt, chats = [chatId]) {
	j.record(r.id, a, { type: "hello", identityId: r.identity_id, runtimeId: r.runtime_id }, 4, deadline());
	for (const chat of chats)
		j.record(r.id, a, { type: "source", source: { chatId: chat, generation, position: "0" } }, 5, deadline());
	j.record(r.id, a, { type: "initialized" }, 6, deadline());
}
export function batch(position = 0, chat = chatId): DeliveryBatch {
	return {
		source: { chatId: chat, generation },
		start: String(position),
		end: String(position + 1),
		tail: String(position + 1),
		messages: [
			{
				position: String(position),
				messageId: `message-${position}`,
				fromAgentId: runtimeId,
				toAgentId: identityId,
				createdAt: generation,
			},
		],
	};
}
export function enqueue(j: Journal, r: ReceiverRow, a: Attempt, position = 0, chat = chatId) {
	const value = batch(position, chat);
	j.record(r.id, a, { type: "batch", batch: value }, 10 + position, deadline());
	return value;
}
export function selector(r: ReceiverRow, id: string) {
	return { contextKey: r.context_key, receiverId: r.id, batchId: id, revision: r.assignment_revision };
}

export function channelFixture() {
	const f = fixture();
	const j = f.journal;
	const r = selected(j, "claude:review", { endpoint: { harness: "claude", sessionId: "review" } });
	const processStart = processIdentity(process.pid);
	if (!processStart) throw new Error("Expected current process identity");
	const binding = { pid: process.pid, processStart };
	const row = j.registerBinding({ ...binding, contextKey: r.context_key, hookStart: "1" }, 1, deadline());
	if (!row) throw new Error("Expected binding");
	const captured = { ...fences(r), binding, bindingRevision: row.binding_revision };
	return { ...f, j, r, captured };
}
