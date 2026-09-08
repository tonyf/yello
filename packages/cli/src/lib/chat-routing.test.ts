import { expect, test } from "bun:test";
import { changeChatRoute, defaultChats, listRoutes } from "./chat-routing";
import { chatId, deadline, selected } from "./delivery/fixtures/journal";
import { lifecycleFixture } from "./delivery/fixtures/lifecycle";
import { changeReceiverPreference } from "./session-service";

test("claim creates an explicit pin, repeat is a no-op, and every route change bumps revisions", () => {
	const f = lifecycleFixture();
	const r = selected(f.journal);
	expect(changeChatRoute({ kind: "claim", chat: chatId })).toEqual({
		chatId,
		from: r.id,
		to: r.id,
		movedBatches: 0,
		changed: true,
	});
	expect(f.journal.receiver(r.id, deadline()).route_revision).toBe(r.route_revision + 1);
	expect(changeChatRoute({ kind: "claim", chat: chatId })).toEqual({
		chatId,
		from: r.id,
		to: r.id,
		movedBatches: 0,
		changed: false,
	});
	expect(listRoutes()).toEqual({ default: r.id, routes: [{ chatId, receiverId: r.id, context: r.context_key }] });
});

test("route --to accepts only context keys and Journal validates server, identity, and enabled destination", async () => {
	const f = lifecycleFixture();
	const r = selected(f.journal);
	const to = selected(f.journal, "codex:two");
	expect(changeChatRoute({ kind: "route", chat: chatId, to: to.context_key })).toEqual({
		chatId,
		from: r.id,
		to: to.id,
		movedBatches: 0,
		changed: true,
	});
	expect(() => changeChatRoute({ kind: "route", chat: chatId, to: to.id })).toThrow(
		expect.objectContaining({ code: "route_target_missing" }),
	);
	process.env.CODEX_THREAD_ID = "two";
	await changeReceiverPreference(to.id, "paused");
	process.env.CODEX_THREAD_ID = "one";
	expect(() => changeChatRoute({ kind: "route", chat: chatId, to: to.context_key })).toThrow(
		expect.objectContaining({ code: "receiver_disabled" }),
	);
	const other = selected(f.journal, "codex:other", { identityId: "another" });
	expect(() => changeChatRoute({ kind: "route", chat: chatId, to: other.context_key })).toThrow(
		expect.objectContaining({ code: "identity_mismatch" }),
	);
	expect(() => changeChatRoute({ kind: "claim", chat: "not-uuid" })).toThrow();
});

test("release follows even a disabled default, default is a separate operation", async () => {
	const f = lifecycleFixture();
	const first = selected(f.journal);
	const second = selected(f.journal, "codex:two");
	changeChatRoute({ kind: "route", chat: chatId, to: second.context_key });
	await changeReceiverPreference(first.id, "paused");
	expect(changeChatRoute({ kind: "release", chat: chatId })).toEqual({
		chatId,
		from: second.id,
		to: first.id,
		movedBatches: 0,
		changed: true,
	});
	process.env.CODEX_THREAD_ID = "two";
	expect(defaultChats()).toEqual({
		receiverId: second.id,
		previous: first.id,
		movedChats: 0,
		movedBatches: 0,
		changed: true,
	});
	expect(defaultChats()).toEqual({
		receiverId: second.id,
		previous: second.id,
		movedChats: 0,
		movedBatches: 0,
		changed: false,
	});
});
