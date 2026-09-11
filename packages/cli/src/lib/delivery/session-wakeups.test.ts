import { expect, spyOn, test } from "bun:test";
import { CliError } from "@/lib/json-output";
import { sessionFixture } from "./fixtures/session-fixture";
import { SessionChild } from "./session-child";

test("idle sessions do not reread preferences or scan children between repair deadlines", async () => {
	const f = sessionFixture();

	for (let i = 0; i < 500; i++) f.add();
	f.select({ mode: "peers", peerProfileIds: [] });
	f.adapter.onReadinessChange = () => () => {};

	await f.start();
	const refresh = spyOn(f.manager, "refreshPreference");
	const automatic = spyOn(SessionChild.prototype, "automatic");

	try {
		await f.clock.advance(28000);
		expect(refresh).not.toHaveBeenCalled();
		expect(automatic).not.toHaveBeenCalled();
		expect(f.stats().readiness).toBe(1);
		await f.clock.advance(1000);
		expect(refresh).toHaveBeenCalledTimes(1);
		expect(f.stats().readiness).toBe(2);
	} finally {
		refresh.mockRestore();
		automatic.mockRestore();
		await f.manager.close();
	}

	expect(f.clock.pending).toBe(0);
});

test("activity wakes only its chat and a batch seals at its exact quiet deadline", async () => {
	const f = sessionFixture();
	const selected = f.add();

	for (let i = 0; i < 200; i++) f.add();
	f.select({ mode: "peers", peerProfileIds: [selected.agentBId] });
	await f.start();
	await f.clock.advance(5000);
	const automatic = spyOn(SessionChild.prototype, "automatic");

	try {
		f.message(selected, "wake this chat only");
		f.hint(selected.id);
		await f.clock.flush();
		expect(f.reads.at(-1)?.time).toBe(6000);
		expect(automatic.mock.calls.length).toBeLessThan(30);
		await f.clock.advance(299);
		expect(f.submissions).toHaveLength(0);
		await f.clock.advance(1);
		expect(f.submissions).toHaveLength(1);
		expect(f.submissions[0]).toMatchObject({ chatId: selected.id });
	} finally {
		automatic.mockRestore();
		await f.manager.close();
	}

	expect(f.clock.pending).toBe(0);
});

test("initialization retries at its deadline without a discovery sweep or activity hint", async () => {
	const f = sessionFixture();
	const chat = f.add();
	f.failures.set(chat.id, new CliError("Try later", "unavailable", 503));

	try {
		await f.start();
		const retry = f.manager.status(chat.id).chats[0]?.retryAt;
		expect(retry).toBeNumber();

		if (retry === undefined) throw new Error("Missing retry deadline");
		f.failures.delete(chat.id);
		await f.clock.advance(retry - f.clock.now() - 1);
		expect(f.inspectionsRead).toEqual([chat.id]);
		await f.clock.advance(1);
		expect(f.inspectionsRead).toEqual([chat.id, chat.id]);
		expect(f.claims).toEqual([chat.id]);
	} finally {
		await f.manager.close();
	}

	expect(f.clock.pending).toBe(0);
});

test("native readiness notifications wake a pending session and unsubscribe on close", async () => {
	const f = sessionFixture();
	const chat = f.add("waiting for native readiness");
	let ready = false;
	let changed: (() => void) | undefined;
	f.adapter.ready = async () => ready;
	f.adapter.onReadinessChange = (listener) => {
		changed = listener;

		return () => {
			changed = undefined;
		};
	};

	try {
		await f.start();
		expect(f.claims).toHaveLength(0);
		ready = true;
		changed?.();
		await f.clock.flush();
		expect(f.claims).toEqual([chat.id]);
		await f.clock.advance(300);
		expect(f.submissions).toHaveLength(1);
	} finally {
		await f.manager.close();
	}

	expect(changed).toBeUndefined();
	expect(f.clock.pending).toBe(0);
});

test("pending content still seals on its deadline while an outgoing command is held", async () => {
	const f = sessionFixture();
	const chat = f.add();
	const gate = Promise.withResolvers<void>();
	const append = f.api.appendOperation;
	f.api.appendOperation = async (...args) => {
		await gate.promise;

		return append(...args);
	};

	let sending: Promise<unknown> | undefined;

	try {
		await f.start();
		await f.clock.advance(5000);
		sending = f.manager.send(chat.id, "held outgoing write", crypto.randomUUID());
		await f.clock.flush();
		f.message(chat, "incoming during send");
		f.hint(chat.id);
		await f.clock.advance(299);
		expect(f.manager.status(chat.id).chats[0]?.pending).toBeUndefined();
		await f.clock.advance(1);
		expect(f.manager.status(chat.id).chats[0]?.pending).toMatchObject({ messages: 1, attempts: 0 });
		expect(f.submissions).toHaveLength(0);
		gate.resolve();
		await sending;
		await f.clock.flush();
		expect(f.submissions).toHaveLength(1);
	} finally {
		gate.resolve();
		await sending;
		await f.manager.close();
	}

	expect(f.clock.pending).toBe(0);
});

test("an acknowledged batch does not postpone the next batch's quiet deadline", async () => {
	const f = sessionFixture();
	const chat = f.add("first batch");

	try {
		f.manager.start();
		f.snapshot();
		await f.clock.advance(300);
		expect(f.submissions).toHaveLength(1);
		f.message(chat, "second batch");
		const first = f.batch(chat.id);
		await f.manager.ack(chat.id, first.id, first.receipt);
		await f.clock.advance(299);
		expect(f.submissions).toHaveLength(1);
		await f.clock.advance(1);
		expect(f.submissions).toHaveLength(2);
	} finally {
		await f.manager.close();
	}

	expect(f.clock.pending).toBe(0);
});
