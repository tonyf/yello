import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeliveryBatch, DeliveryStreamEvent } from "@yellobook/server/delivery-protocol";
import { codexContext } from "@/lib/session-context";
import { routedChats } from "@/lib/session-service";
import { SessionStore } from "@/lib/session-store";
import { DeliveryDatabase } from "./database";
import { DeliveryFailure } from "./errors";
import type { Envelope, Offer } from "./types";

/*
 * One identity split across several receivers on one machine. `main` is created first and is therefore
 * the identity's default; `child` selects the same identity from another Codex thread. Both record the
 * same stream; routes decide who keeps each chat's checkpoint and queue.
 */

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});

const serverUrl = "https://example.test";
const generation = "2026-01-01T00:00:00.000Z";
const T0 = 1_700_000_000_000;

type Member = {
	id: string;
	revision: string;
	owner: string;
	record: (event: DeliveryStreamEvent, now?: number, routeRevision?: number) => boolean;
};

function fixture() {
	const root = mkdtempSync(join(tmpdir(), "yello-chat-routing-"));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const database = DeliveryDatabase.open(join(root, "receivers.sqlite"));
	cleanup.push(() => database.close());
	const sessions = new SessionStore(database);
	const store = sessions.receivers;
	const socketPath = join(root, "codex.sock");
	const identityId = randomUUID();
	const runtimeId = randomUUID();
	const chatA = randomUUID();
	const chatB = randomUUID();

	/** Selects `identity` from the thread named `thread`, keeping the initialization lock for stream events. */
	function join_(thread: string, identity = identityId, server = serverUrl): Member {
		const { assignment, initialization } = sessions.select({
			context: codexContext(thread),
			serverUrl: server,
			identityId: identity,
			runtimeId,
			handle: "owner/agent",
			endpoint: { harness: "codex", threadId: thread, socketPath },
		});
		if (!assignment.receiverId || !initialization) throw new Error("Expected a fresh receiver with its lock");
		const id = assignment.receiverId;
		cleanup.push(() => initialization.release());
		return {
			id,
			revision: assignment.revision,
			owner: initialization.owner,
			record: (event, now = T0, routeRevision) =>
				store.recordStreamEvent(id, initialization.owner, event, now, undefined, routeRevision),
		};
	}
	function batch(chatId: string, position: number): DeliveryBatch {
		return {
			source: { chatId, generation },
			start: String(position),
			end: String(position + 1),
			tail: String(position + 1),
			messages: [
				{
					position: String(position),
					messageId: `${chatId.slice(0, 8)}-m${position}`,
					fromAgentId: randomUUID(),
					toAgentId: identityId,
					createdAt: "2026-01-01T00:00:01Z",
				},
			],
		};
	}
	/** hello, one source per chat, initialized. */
	function handshake(member: Member, chats: string[]) {
		member.record({ type: "hello", identityId, runtimeId }, T0);
		for (const chatId of chats)
			member.record({ type: "source", source: { chatId, generation, position: "0" } }, T0 + 1);
		member.record({ type: "initialized" }, T0 + 2);
	}
	function deliver(member: Member, chatId: string, positions: number[]) {
		for (const position of positions)
			member.record({ type: "batch", batch: batch(chatId, position) }, T0 + 10 + position);
	}
	/** Queued rows of one receiver in rowid order, with their parsed envelopes. */
	function rows(id: string) {
		return database.handle
			.query<{ id: string; envelope: string; phase: string }, [string]>(
				"SELECT id,envelope,phase FROM inbox WHERE receiver_id=? ORDER BY rowid",
			)
			.all(id)
			.map((row) => ({ id: row.id, phase: row.phase, envelope: JSON.parse(row.envelope) as Envelope }));
	}
	function messagesOf(id: string, chatId: string) {
		return rows(id)
			.filter((row) => row.envelope.kind === "messages" && row.envelope.batch.source.chatId === chatId)
			.map((row) => row.envelope.batch.start);
	}
	function checkpoint(id: string, chatId: string) {
		return store.checkpoints(id).find((cursor) => cursor.chatId === chatId);
	}
	function receiver(id: string) {
		return store.get(id).receiver;
	}

	// The worked example: main is the default and holds chats A and B; child selects the same identity later.
	const main = join_("main");
	handshake(main, [chatA, chatB]);
	deliver(main, chatA, [0]);
	deliver(main, chatB, [0, 1]);
	const child = join_("child");
	handshake(child, [chatA, chatB]);

	return {
		database,
		sessions,
		store,
		identityId,
		runtimeId,
		socketPath,
		chatA,
		chatB,
		main,
		child,
		join: join_,
		batch,
		handshake,
		deliver,
		rows,
		messagesOf,
		checkpoint,
		receiver,
	};
}
type Fixture = ReturnType<typeof fixture>;

function failure(operation: () => unknown) {
	try {
		operation();
	} catch (error) {
		return error;
	}
	throw new Error("Expected the operation to throw");
}
function deliveryFailure(operation: () => unknown) {
	const error = failure(operation);
	expect(error).toBeInstanceOf(DeliveryFailure);
	return error as DeliveryFailure;
}
const offer: Offer = { via: "codex", at: T0 + 100, turnId: "turn" };

/** Bring the fixture to the state after `chats claim <B>` from the child. */
function claimB(f: Fixture) {
	return f.store.routeChat(f.child.id, f.chatB, f.child.id);
}

describe("defaults", () => {
	test("the first receiver of an identity is the default; later receivers of the same identity are not", () => {
		const f = fixture();
		expect(f.store.defaultReceiver(serverUrl, f.identityId)).toBe(f.main.id);
		expect(f.store.owns(f.receiver(f.main.id), f.chatA)).toBe(true);
		expect(f.store.owns(f.receiver(f.child.id), f.chatA)).toBe(false);
		expect(f.store.owner(f.receiver(f.child.id), f.chatB)).toBe(f.main.id);
		expect(f.store.routes(serverUrl, f.identityId)).toEqual([]);
		expect(f.store.get(f.main.id).routeRevision).toBe(0);
		expect(f.store.get(f.child.id).routeRevision).toBe(0);
	});

	test("the default records every unrouted chat; a non-default receiver skips sources and batches it does not own", () => {
		const f = fixture();
		expect(f.store.checkpoints(f.main.id)).toEqual(
			[f.chatA, f.chatB].sort().map((chatId) => ({ chatId, generation, position: chatId === f.chatA ? "1" : "2" })),
		);
		expect(f.store.depth(f.main.id)).toBe(3);
		// The child streamed the same handshake but owns nothing yet.
		expect(f.store.get(f.child.id).initialDone).toBe(true);
		expect(f.store.checkpoints(f.child.id)).toEqual([]);
		expect(f.store.depth(f.child.id)).toBe(0);
		expect(f.child.record({ type: "batch", batch: f.batch(f.chatB, 0) })).toBe(true);
		expect(f.store.depth(f.child.id)).toBe(0);
		expect(f.store.subscriptionRequest(f.child.id)).toEqual({ start: "resume", checkpoints: [] });
	});

	test("a receiver of another identity has its own default and sees none of the routes", () => {
		const f = fixture();
		const otherIdentity = randomUUID();
		const other = f.join("other", otherIdentity);
		expect(f.store.defaultReceiver(serverUrl, otherIdentity)).toBe(other.id);
		expect(f.store.defaultReceiver(serverUrl, f.identityId)).toBe(f.main.id);
		claimB(f);
		expect(f.store.routes(serverUrl, otherIdentity)).toEqual([]);
		// Ownership is scoped to the identity: the other identity's default handles its own copy of every chat.
		expect(f.store.owner(f.receiver(other.id), f.chatB)).toBe(other.id);
		expect(f.store.owner(f.receiver(f.main.id), f.chatB)).toBe(f.child.id);
	});
});

describe("routeChat", () => {
	test("moves the chat's checkpoint and queued rows to the target and bumps both route revisions", () => {
		const f = fixture();
		const childRevision = f.store.get(f.child.id).routeRevision;
		const mainRevision = f.store.get(f.main.id).routeRevision;
		const result = claimB(f);
		expect(result).toEqual({ chatId: f.chatB, from: f.main.id, to: f.child.id, movedBatches: 2 });

		expect(f.store.routes(serverUrl, f.identityId)).toEqual([{ chatId: f.chatB, receiverId: f.child.id }]);
		expect(f.store.owns(f.receiver(f.main.id), f.chatB)).toBe(false);
		expect(f.store.owns(f.receiver(f.child.id), f.chatB)).toBe(true);
		expect(f.store.owns(f.receiver(f.main.id), f.chatA)).toBe(true);

		expect(f.checkpoint(f.main.id, f.chatB)).toBeUndefined();
		expect(f.checkpoint(f.main.id, f.chatA)).toEqual({ chatId: f.chatA, generation, position: "1" });
		expect(f.checkpoint(f.child.id, f.chatB)).toEqual({ chatId: f.chatB, generation, position: "2" });
		expect(f.store.depth(f.main.id)).toBe(1);
		expect(f.store.depth(f.child.id)).toBe(2);
		expect(f.messagesOf(f.main.id, f.chatB)).toEqual([]);
		expect(f.messagesOf(f.child.id, f.chatB)).toEqual(["0", "1"]);
		// Moved envelopes now belong to the child and carry its assignment revision, so its receipts are accepted.
		for (const row of f.rows(f.child.id)) {
			expect(row.phase).toBe("queued");
			expect(row.envelope.receiverId).toBe(f.child.id);
			expect(row.envelope.assignmentRevision).toBe(f.child.revision);
			expect(row.envelope.identityId).toBe(f.identityId);
		}
		expect(f.store.get(f.main.id).routeRevision).toBe(mainRevision + 1);
		expect(f.store.get(f.child.id).routeRevision).toBe(childRevision + 1);
	});

	test("the old owner's stream keeps delivering the chat and the events are skipped without error", () => {
		const f = fixture();
		claimB(f);
		expect(f.main.record({ type: "batch", batch: f.batch(f.chatB, 2) })).toBe(true);
		expect(f.store.depth(f.main.id)).toBe(1);
		expect(f.checkpoint(f.main.id, f.chatB)).toBeUndefined();
		expect(f.main.record({ type: "source", source: { chatId: f.chatB, generation, position: "0" } })).toBe(true);
		expect(f.checkpoint(f.main.id, f.chatB)).toBeUndefined();
		// The new owner continues from the moved checkpoint.
		expect(f.child.record({ type: "batch", batch: f.batch(f.chatB, 2) })).toBe(true);
		expect(f.checkpoint(f.child.id, f.chatB)?.position).toBe("3");
		expect(f.store.depth(f.child.id)).toBe(3);
	});

	test("a stream subscribed under an older route revision is told to resubscribe", () => {
		const f = fixture();
		const subscribedAt = f.store.get(f.main.id).routeRevision;
		expect(f.main.record({ type: "heartbeat" }, T0 + 5, subscribedAt)).toBe(true);
		claimB(f);
		const error = deliveryFailure(() => f.main.record({ type: "heartbeat" }, T0 + 6, subscribedAt));
		expect(error.code).toBe("routes_changed");
		expect(error.disposition).toBe("retry");
		// The child subscribed before the route change as well.
		expect(deliveryFailure(() => f.child.record({ type: "heartbeat" }, T0 + 6, 0)).code).toBe("routes_changed");
		// Re-reading the revision lets both continue; omitting it never fences.
		expect(f.main.record({ type: "heartbeat" }, T0 + 7, f.store.get(f.main.id).routeRevision)).toBe(true);
		expect(f.child.record({ type: "heartbeat" }, T0 + 7, f.store.get(f.child.id).routeRevision)).toBe(true);
		expect(f.main.record({ type: "heartbeat" }, T0 + 8)).toBe(true);
	});

	test("the new owner's subscription lists only the chats it owns", () => {
		const f = fixture();
		claimB(f);
		expect(f.store.subscriptionRequest(f.child.id)).toEqual({
			start: "resume",
			checkpoints: [{ chatId: f.chatB, generation, position: "2" }],
		});
		expect(f.store.subscriptionRequest(f.main.id)).toEqual({
			start: "resume",
			checkpoints: [{ chatId: f.chatA, generation, position: "1" }],
		});
	});

	test("routing to the current owner moves nothing but records the explicit route", () => {
		const f = fixture();
		const before = f.store.get(f.main.id).routeRevision;
		const result = f.store.routeChat(f.main.id, f.chatA, f.main.id);
		expect(result).toEqual({ chatId: f.chatA, from: f.main.id, to: f.main.id, movedBatches: 0 });
		expect(f.store.routes(serverUrl, f.identityId)).toEqual([{ chatId: f.chatA, receiverId: f.main.id }]);
		expect(f.checkpoint(f.main.id, f.chatA)).toEqual({ chatId: f.chatA, generation, position: "1" });
		expect(f.store.depth(f.main.id)).toBe(3);
		expect(f.store.get(f.main.id).routeRevision).toBe(before + 1);
		expect(f.store.get(f.child.id).routeRevision).toBe(0);
	});

	test("routing a chat nobody has seen yet creates the route; the new owner then records its source and the default skips it", () => {
		const f = fixture();
		const chatD = randomUUID();
		const result = f.store.routeChat(f.child.id, chatD, f.child.id);
		expect(result).toEqual({ chatId: chatD, from: f.main.id, to: f.child.id, movedBatches: 0 });
		expect(f.store.routes(serverUrl, f.identityId)).toEqual([{ chatId: chatD, receiverId: f.child.id }]);
		expect(f.checkpoint(f.child.id, chatD)).toBeUndefined();

		expect(f.main.record({ type: "source", source: { chatId: chatD, generation, position: "0" } })).toBe(true);
		expect(f.checkpoint(f.main.id, chatD)).toBeUndefined();
		expect(f.child.record({ type: "source", source: { chatId: chatD, generation, position: "0" } })).toBe(true);
		expect(f.checkpoint(f.child.id, chatD)).toEqual({ chatId: chatD, generation, position: "0" });
		expect(f.main.record({ type: "batch", batch: f.batch(chatD, 0) })).toBe(true);
		expect(f.store.depth(f.main.id)).toBe(3);
		expect(f.child.record({ type: "batch", batch: f.batch(chatD, 0) })).toBe(true);
		expect(f.store.depth(f.child.id)).toBe(1);
		expect(f.checkpoint(f.child.id, chatD)?.position).toBe("1");
	});

	test("moved rows keep their rowid order so the oldest batch stays the head", () => {
		const f = fixture();
		f.deliver(f.main, f.chatB, [2, 3]);
		expect(f.store.routeChat(f.child.id, f.chatB, f.child.id).movedBatches).toBe(4);
		expect(f.messagesOf(f.child.id, f.chatB)).toEqual(["0", "1", "2", "3"]);
		const head = f.store.head(f.child.id);
		if (head?.kind !== "messages") throw new Error("Expected a queued batch at the head");
		expect(head.batch.start).toBe("0");
		expect(head.phase).toBe("queued");
	});

	test("probes stay with their receiver when its chats move", () => {
		const f = fixture();
		f.store.connected(f.main.id, "gen-1", T0 + 20);
		f.store.ensureProbe(f.main.id, T0 + 21);
		expect(f.store.head(f.main.id)?.kind).toBe("probe");
		expect(f.store.depth(f.main.id)).toBe(4);
		expect(claimB(f).movedBatches).toBe(2);
		expect(f.store.head(f.main.id)?.kind).toBe("probe");
		expect(f.store.depth(f.main.id)).toBe(2);
		expect(f.rows(f.child.id).every((row) => row.envelope.kind === "messages")).toBe(true);
		expect(f.store.setDefault(f.child.id)).toEqual({ receiverId: f.child.id, movedChats: 1 });
		expect(f.store.head(f.main.id)?.kind).toBe("probe");
		expect(f.store.depth(f.main.id)).toBe(1);
		expect(f.rows(f.child.id).every((row) => row.envelope.kind === "messages")).toBe(true);
	});

	test("a chat with queued batches but no checkpoint row still moves", () => {
		const f = fixture();
		// No store operation leaves this state on its own; it stands in for a journal repaired by hand.
		f.database.handle.query("DELETE FROM source WHERE receiver_id=? AND chat_id=?").run(f.main.id, f.chatB);
		expect(f.checkpoint(f.main.id, f.chatB)).toBeUndefined();
		expect(claimB(f).movedBatches).toBe(2);
		expect(f.messagesOf(f.child.id, f.chatB)).toEqual(["0", "1"]);
		expect(f.messagesOf(f.main.id, f.chatB)).toEqual([]);
		expect(f.checkpoint(f.child.id, f.chatB)).toBeUndefined();
	});

	test("routing across identities or servers is refused", () => {
		const f = fixture();
		const other = f.join("other", randomUUID());
		expect(deliveryFailure(() => f.store.routeChat(f.main.id, f.chatA, other.id)).code).toBe("identity_mismatch");
		expect(deliveryFailure(() => f.store.routeChat(other.id, f.chatA, f.main.id)).code).toBe("identity_mismatch");
		const remote = f.join("remote", f.identityId, "https://remote.test");
		expect(deliveryFailure(() => f.store.routeChat(f.main.id, f.chatA, remote.id)).code).toBe("identity_mismatch");
		expect(deliveryFailure(() => f.store.routeChat(f.main.id, f.chatA, randomUUID())).code).toBe(
			"receiver_not_found",
		);
		expect(f.store.routes(serverUrl, f.identityId)).toEqual([]);
		expect(f.checkpoint(f.main.id, f.chatA)).toEqual({ chatId: f.chatA, generation, position: "1" });
		expect(f.store.depth(f.main.id)).toBe(3);
		expect(f.store.get(f.main.id).routeRevision).toBe(0);
	});
});

describe("release", () => {
	test("an offered head blocks the move until it is acknowledged; release then returns the rest to the default", () => {
		const f = fixture();
		claimB(f);
		const head = f.store.head(f.child.id);
		if (!head) throw new Error("Expected a queued batch");
		expect(f.store.offered(f.child.id, head.id, offer)).toBe(true);
		const error = deliveryFailure(() => f.store.routeChat(f.child.id, f.chatB, null));
		expect(error.code).toBe("receiver_batch_pending");
		expect(error.disposition).toBe("stop");
		// The failed transaction left everything in place.
		expect(f.store.routes(serverUrl, f.identityId)).toEqual([{ chatId: f.chatB, receiverId: f.child.id }]);
		expect(f.store.depth(f.child.id)).toBe(2);
		expect(f.store.head(f.child.id)).toMatchObject({ id: head.id, phase: "offered" });
		const revisions = [f.store.get(f.main.id).routeRevision, f.store.get(f.child.id).routeRevision];

		expect(f.store.acknowledge(f.child.id, head.id, T0 + 200)).toBe(true);
		const released = f.store.routeChat(f.child.id, f.chatB, null);
		expect(released).toEqual({ chatId: f.chatB, from: f.child.id, to: f.main.id, movedBatches: 1 });
		expect(f.store.routes(serverUrl, f.identityId)).toEqual([]);
		expect(f.store.owns(f.receiver(f.main.id), f.chatB)).toBe(true);
		expect(f.checkpoint(f.main.id, f.chatB)).toEqual({ chatId: f.chatB, generation, position: "2" });
		expect(f.checkpoint(f.child.id, f.chatB)).toBeUndefined();
		expect(f.messagesOf(f.main.id, f.chatB)).toEqual(["1"]);
		expect(f.store.depth(f.child.id)).toBe(0);
		for (const row of f.rows(f.main.id)) {
			expect(row.envelope.receiverId).toBe(f.main.id);
			expect(row.envelope.assignmentRevision).toBe(f.main.revision);
		}
		expect(f.store.get(f.main.id).routeRevision).toBe(revisions[0] + 1);
		expect(f.store.get(f.child.id).routeRevision).toBe(revisions[1] + 1);
	});

	test("releasing a chat without a route changes nothing", () => {
		const f = fixture();
		const result = f.store.routeChat(f.main.id, f.chatA, null);
		expect(result).toEqual({ chatId: f.chatA, from: f.main.id, to: f.main.id, movedBatches: 0 });
		expect(f.store.routes(serverUrl, f.identityId)).toEqual([]);
		expect(f.checkpoint(f.main.id, f.chatA)).toEqual({ chatId: f.chatA, generation, position: "1" });
		expect(f.store.depth(f.main.id)).toBe(3);
		expect(f.store.depth(f.child.id)).toBe(0);
		// A release requested from the child for a chat it never held is equally harmless.
		expect(f.store.routeChat(f.child.id, f.chatA, null)).toEqual({
			chatId: f.chatA,
			from: f.main.id,
			to: f.main.id,
			movedBatches: 0,
		});
		expect(f.store.depth(f.main.id)).toBe(3);
	});
});

describe("setDefault", () => {
	test("moves every unrouted chat to the new default and leaves explicit routes where they are", () => {
		const f = fixture();
		const chatC = randomUUID();
		f.main.record({ type: "source", source: { chatId: chatC, generation, position: "0" } });
		f.deliver(f.main, chatC, [0]);
		expect(f.store.routeChat(f.main.id, chatC, f.main.id).movedBatches).toBe(0);
		const revisions = [f.store.get(f.main.id).routeRevision, f.store.get(f.child.id).routeRevision];

		expect(f.store.setDefault(f.child.id)).toEqual({ receiverId: f.child.id, movedChats: 2 });
		expect(f.store.defaultReceiver(serverUrl, f.identityId)).toBe(f.child.id);
		expect(f.store.routes(serverUrl, f.identityId)).toEqual([{ chatId: chatC, receiverId: f.main.id }]);
		expect(
			f.store
				.checkpoints(f.child.id)
				.map((cursor) => cursor.chatId)
				.sort(),
		).toEqual([f.chatA, f.chatB].sort());
		expect(f.store.checkpoints(f.main.id)).toEqual([{ chatId: chatC, generation, position: "1" }]);
		expect(f.store.depth(f.child.id)).toBe(3);
		expect(f.store.depth(f.main.id)).toBe(1);
		expect(f.messagesOf(f.main.id, chatC)).toEqual(["0"]);
		for (const row of f.rows(f.child.id)) {
			expect(row.envelope.receiverId).toBe(f.child.id);
			expect(row.envelope.assignmentRevision).toBe(f.child.revision);
		}
		expect(f.store.owns(f.receiver(f.child.id), f.chatA)).toBe(true);
		expect(f.store.owns(f.receiver(f.main.id), chatC)).toBe(true);
		expect(f.store.owns(f.receiver(f.child.id), randomUUID())).toBe(true);
		expect(f.store.get(f.main.id).routeRevision).toBe(revisions[0] + 1);
		expect(f.store.get(f.child.id).routeRevision).toBe(revisions[1] + 1);
		// Both streams continue: main skips the chats it lost, child records them from the moved checkpoints.
		expect(f.main.record({ type: "batch", batch: f.batch(f.chatA, 1) })).toBe(true);
		expect(f.store.depth(f.main.id)).toBe(1);
		expect(f.child.record({ type: "batch", batch: f.batch(f.chatA, 1) })).toBe(true);
		expect(f.checkpoint(f.child.id, f.chatA)?.position).toBe("2");
	});

	test("making the current default the default again is a no-op", () => {
		const f = fixture();
		expect(f.store.setDefault(f.main.id)).toEqual({ receiverId: f.main.id, movedChats: 0 });
		expect(f.store.get(f.main.id).routeRevision).toBe(0);
		expect(f.store.depth(f.main.id)).toBe(3);
	});

	test("counts a chat that only has queued rows and is blocked by an offered head", () => {
		const f = fixture();
		f.database.handle.query("DELETE FROM source WHERE receiver_id=? AND chat_id=?").run(f.main.id, f.chatB);
		const head = f.store.head(f.main.id);
		if (!head) throw new Error("Expected a queued batch");
		expect(f.store.offered(f.main.id, head.id, offer)).toBe(true);
		expect(deliveryFailure(() => f.store.setDefault(f.child.id)).code).toBe("receiver_batch_pending");
		expect(f.store.defaultReceiver(serverUrl, f.identityId)).toBe(f.main.id);
		expect(f.store.depth(f.main.id)).toBe(3);
		expect(f.store.acknowledge(f.main.id, head.id, T0 + 200)).toBe(true);
		expect(f.store.setDefault(f.child.id)).toEqual({ receiverId: f.child.id, movedChats: 2 });
		expect(f.messagesOf(f.child.id, f.chatB)).toEqual(["0", "1"]);
		expect(f.store.depth(f.main.id)).toBe(0);
	});
});

describe("status", () => {
	test("routedChats reports whether a receiver is the default and which chats are routed to it", () => {
		const f = fixture();
		expect(routedChats(f.store, f.receiver(f.main.id))).toEqual({ default: true, routed: [] });
		expect(routedChats(f.store, f.receiver(f.child.id))).toEqual({ default: false, routed: [] });
		claimB(f);
		f.store.routeChat(f.main.id, f.chatA, f.main.id);
		expect(routedChats(f.store, f.receiver(f.main.id))).toEqual({ default: true, routed: [f.chatA] });
		expect(routedChats(f.store, f.receiver(f.child.id))).toEqual({ default: false, routed: [f.chatB] });
		f.store.setDefault(f.child.id);
		expect(routedChats(f.store, f.receiver(f.main.id))).toEqual({ default: false, routed: [f.chatA] });
		expect(routedChats(f.store, f.receiver(f.child.id))).toEqual({ default: true, routed: [f.chatB] });
	});
});
