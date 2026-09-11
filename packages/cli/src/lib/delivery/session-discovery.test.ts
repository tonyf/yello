import { afterEach, expect, test } from "bun:test";
import { CliError } from "@/lib/json-output";
import { sessionFixture } from "./fixtures/session-fixture";

const fixtures: ReturnType<typeof sessionFixture>[] = [];

const gates: ReturnType<typeof Promise.withResolvers<void>>[] = [];

function gate() {
	const value = Promise.withResolvers<void>();
	gates.push(value);

	return value;
}

function fixture() {
	const f = sessionFixture();
	fixtures.push(f);

	return f;
}

afterEach(async () => {
	for (const value of gates.splice(0)) value.resolve();

	for (const f of fixtures.splice(0)) {
		await f.manager.close();
		expect(f.stats().activeReads).toBe(0);
		expect(f.clock.pending).toBe(0);
	}
});

test.each(["paused", "unconfigured"])("A02 10,000 %s chats do no automatic work", async (mode) => {
	const f = fixture();

	for (let i = 0; i < 10000; i++) f.add();
	f.select({ mode: mode === "paused" ? "all" : "unconfigured" }, mode === "paused");
	await f.start();
	await f.clock.advance(6000);
	expect(f.manager.status().total).toBe(10000);
	expect(f.inspectionsRead).toEqual([]);
	expect(f.claims).toEqual([]);
	expect(f.reads).toEqual([]);
	const selected = f.chats.at(-1)!;
	f.select({ mode: "peers", peerProfileIds: [selected.agentBId] });
	await f.clock.advance(100);
	expect(f.inspectionsRead).toEqual([selected.id]);
	expect(f.claims).toEqual([selected.id]);
});

test("A04 unknown sends release the foreground lookup slot before initialization", async () => {
	const f = fixture();
	const background = [f.add(), f.add()];
	const blocked = gate();
	const inspect = f.api.inspectDelivery;
	const entered: string[] = [];
	f.api.inspectDelivery = async (id) => {
		entered.push(id);

		if (background.some((chat) => chat.id === id)) await blocked.promise;

		return inspect(id);
	};

	await f.start();
	const unknown = f.add();
	const sent = f.manager.send(unknown.id, "unknown foreground", crypto.randomUUID());
	await f.clock.advance(100);
	expect(entered.filter((id) => id === unknown.id)).toHaveLength(2);
	expect(f.writes.map((entry) => entry.chat)).toEqual([unknown.id]);
	expect(f.manager.status().diagnostics.lanes.background.active).toBe(2);
	await sent;
});

test.each(["abort", "deadline"])("A04 %s removes queued unknown demand before any lookup or claim", async (cancel) => {
	const f = fixture();
	f.select({ mode: "unconfigured" });
	await f.start();

	const first = f.add(),
		second = f.add();

	const blocked = gate();
	const inspect = f.api.inspectDelivery;
	f.api.inspectDelivery = async (id) => {
		if (id === first.id) await blocked.promise;

		return inspect(id);
	};

	const controller = new AbortController();
	const active = f.manager.send(first.id, "first", crypto.randomUUID()).catch((error) => error);
	const queued = f.manager.send(second.id, "second", crypto.randomUUID(), controller.signal).catch((error) => error);
	await f.clock.advance(100);
	expect(f.manager.status().diagnostics.lanes.foreground).toMatchObject({ active: 1, queued: 1 });

	if (cancel === "abort") controller.abort();
	else await f.clock.advance(30000);
	expect(await queued).toMatchObject({ code: "delivery_suspended" });
	blocked.resolve();
	await active;
	await f.clock.advance(100);
	expect(f.inspectionsRead).not.toContain(second.id);
	expect(f.claims).not.toContain(second.id);
	expect(f.writes.some((entry) => entry.chat === second.id)).toBe(false);
	expect(f.manager.status().diagnostics.lookups).toBe(0);
});

test.each(["queued", "active"])("A05 distinct commands join one %s initialization", async (placement) => {
	const f = fixture();
	const background = [f.add(), f.add()];
	const target = placement === "active" ? background[0]! : f.add();

	const blocked = gate(),
		targetGate = gate();

	const inspect = f.api.inspectDelivery;
	const entered: string[] = [];
	f.api.inspectDelivery = async (id) => {
		entered.push(id);
		await (id === target.id ? targetGate.promise : blocked.promise);

		return inspect(id);
	};

	await f.start();
	const first = f.manager.send(target.id, "first payload", crypto.randomUUID());
	const second = f.manager.send(target.id, "second payload", crypto.randomUUID());
	await f.clock.advance(100);
	expect(entered.filter((id) => id === target.id)).toHaveLength(1);
	expect(f.manager.status().diagnostics.lanes.foreground.active).toBe(placement === "queued" ? 1 : 0);
	targetGate.resolve();
	await Promise.all([first, second]);
	expect(f.claims.filter((id) => id === target.id)).toHaveLength(1);
	expect(f.writes.filter((entry) => entry.chat === target.id).map((entry) => entry.input.message?.content)).toEqual([
		"first payload",
		"second payload",
	]);
});

test.each(["eligible", "excluded"])(
	"A05 canceled foreground demand demotes or removes %s initialization",
	async (eligibility) => {
		const f = fixture();
		const background = [f.add(), f.add()];
		const target = f.add();

		if (eligibility === "excluded")
			f.select({ mode: "peers", peerProfileIds: background.map((chat) => chat.agentBId) });

		const blocked = gate(),
			foregroundGate = gate();

		const inspect = f.api.inspectDelivery;
		f.api.inspectDelivery = async (id) => {
			if (background.some((chat) => chat.id === id)) await blocked.promise;
			else if (id !== target.id) await foregroundGate.promise;

			return inspect(id);
		};

		await f.start();
		const other = f.add();
		const foreground = f.manager.send(other.id, "foreground blocker", crypto.randomUUID());
		const controller = new AbortController();

		const command = f.manager
			.send(target.id, "canceled", crypto.randomUUID(), controller.signal)
			.catch((error) => error);

		await f.clock.advance(100);
		expect(f.manager.status(target.id).chats[0]?.queue).toBe("foreground");
		controller.abort();
		await command;
		expect(f.manager.status(target.id).chats[0]?.queue).toBe(eligibility === "eligible" ? "background" : undefined);
		foregroundGate.resolve();
		await foreground;
		expect(f.inspectionsRead).not.toContain(target.id);
		blocked.resolve();
		await f.clock.advance(100);
		expect(f.claims.includes(target.id)).toBe(eligibility === "eligible");
		expect(f.writes.some((entry) => entry.chat === target.id)).toBe(false);
	},
);

test("A05 canceling one active initialization waiter preserves another waiter", async () => {
	const f = fixture();
	const chat = f.add();
	f.select({ mode: "unconfigured" });
	await f.start();
	const blocked = gate();
	const inspect = f.api.inspectDelivery;
	f.api.inspectDelivery = async (id) => {
		await blocked.promise;

		return inspect(id);
	};

	const controller = new AbortController();
	const canceled = f.manager.send(chat.id, "canceled", crypto.randomUUID(), controller.signal).catch((error) => error);
	const live = f.manager.send(chat.id, "live", crypto.randomUUID());
	await f.clock.advance(100);
	controller.abort();
	expect(await canceled).toMatchObject({ code: "delivery_suspended" });
	blocked.resolve();
	await live;
	expect(f.inspectionsRead).toEqual([chat.id]);
	expect(f.claims).toEqual([chat.id]);
	expect(f.writes.map((entry) => entry.input.message?.content)).toEqual(["live"]);
});

test("A06 reserved lanes all progress and repeated intents do not grow queues", async () => {
	const f = fixture();
	const retained = f.add("retained");
	await f.start();
	const background = Array.from({ length: 12 }, () => f.add());
	const blocked = gate();
	const inspect = f.api.inspectDelivery;
	const entered: string[] = [];
	f.api.inspectDelivery = async (id) => {
		entered.push(id);
		await blocked.promise;

		return inspect(id);
	};

	f.snapshot(background);
	const target = f.add();
	const command = f.manager.send(target.id, "foreground", crypto.randomUUID());
	await f.clock.advance(100);
	expect(f.manager.status().diagnostics.lanes).toMatchObject({
		foreground: { active: 1 },
		membership: { active: 1 },
		background: { active: 2 },
	});
	expect(entered).toContain(retained.id);
	expect(entered).toContain(target.id);

	for (let i = 0; i < 30; i++) {
		f.snapshot(background);

		for (const chat of background) f.hint(chat.id);
	}

	expect(f.manager.status().diagnostics.lanes.background.queued).toBe(10);
	expect(f.manager.status().diagnostics.lanes.membership.queued).toBe(0);
	blocked.resolve();
	await command;
	await f.clock.advance(100);
	expect(background.every((chat) => f.claims.includes(chat.id))).toBe(true);
	expect(f.manager.status().initializing).toBe(0);
});

test("A08 hints, snapshots and commands preserve a longer initial retry deadline", async () => {
	const f = fixture();
	const chat = f.add();
	f.failures.set(chat.id, new CliError("Rate limited", "rate_limited", 429, undefined, undefined, 12));
	await f.start();
	const deadline = f.manager.status(chat.id).chats[0]!.retryAt!;
	expect(deadline).toBe(12100);

	for (let i = 0; i < 10; i++) {
		f.hint(chat.id);
		f.snapshot();
		await expect(f.manager.send(chat.id, "not yet", crypto.randomUUID())).rejects.toMatchObject({
			code: "rate_limited",
			details: { retryAt: deadline },
		});
		await f.clock.advance(1000);
		expect(f.manager.status(chat.id).chats[0]?.retryAt).toBe(deadline);
	}

	expect(f.inspectionsRead).toEqual([chat.id]);
	expect(f.submissions).toEqual([]);
	f.failures.delete(chat.id);
	await f.clock.advance(deadline - f.clock.now() - 1);
	expect(f.inspectionsRead).toHaveLength(1);
	await f.clock.advance(101);
	expect(f.inspectionsRead).toHaveLength(2);
});

test.each(["pause", "exclude"])("A09 %s retains an expired retry until re-enabled", async (mode) => {
	const f = fixture();
	const chat = f.add();
	f.failures.set(chat.id, new CliError("Try later", "unavailable", 503));
	await f.start();
	const deadline = f.manager.status(chat.id).chats[0]!.retryAt;
	f.select({ mode: mode === "pause" ? "all" : "unconfigured" }, mode === "pause");
	f.failures.delete(chat.id);
	await f.clock.advance(10000);
	expect(f.inspectionsRead).toHaveLength(1);
	expect(f.manager.status(chat.id).chats[0]).toMatchObject({ error: "unavailable", retryAt: deadline });
	f.select({ mode: "all" });
	await f.clock.advance(100);
	expect(f.inspectionsRead).toHaveLength(2);
	expect(f.claims).toEqual([chat.id]);
});

test("A01 excluded discovery metadata creates no inspection backlog", async () => {
	const f = fixture();

	for (let i = 0; i < 10000; i++) f.add();
	const selected = f.add();
	f.select({ mode: "peers", peerProfileIds: [selected.agentBId] });
	f.snapshot();
	expect(f.inspectionsRead).toHaveLength(0);
	expect(f.manager.status().total).toBe(10001);
	await f.start();
	expect(f.inspectionsRead).toEqual([selected.id]);
	expect(f.claims).toEqual([selected.id]);
	f.snapshot();

	for (const chat of f.chats) f.hint(chat.id);
	await f.clock.advance(1000);
	expect(f.inspectionsRead).toEqual([selected.id]);
});

test("A01 snapshot application never starts a directional read for an idle live child", async () => {
	const f = fixture();
	f.add();
	await f.start();
	await f.clock.advance(5000);
	expect(f.manager.status().readConnections).toBe(0);
	const before = f.reads.length;
	f.snapshot();
	expect(f.reads).toHaveLength(before);
	await f.clock.advance(100);
	expect(f.reads).toHaveLength(before + 1);
});

test("A03 a known send starts while background inspections remain blocked", async () => {
	const f = fixture();
	const background = Array.from({ length: 4 }, () => f.add());
	const target = f.add();
	f.select({ mode: "unconfigured" });
	f.snapshot();
	await f.clock.flush();
	const gate = Promise.withResolvers<void>();
	const inspect = f.api.inspectDelivery;
	const entered: string[] = [];
	f.api.inspectDelivery = async (id) => {
		entered.push(id);

		if (background.some((chat) => chat.id === id)) await gate.promise;

		return inspect(id);
	};

	f.select({ mode: "all" });
	await f.start();
	const sent = f.manager.send(target.id, "foreground", crypto.randomUUID());
	void sent.catch(() => {});

	try {
		await f.clock.advance(100);
		expect(entered).toContain(target.id);
		expect(entered.filter((id) => id !== target.id)).toHaveLength(2);
		expect(f.writes.some((entry) => entry.chat === target.id)).toBe(true);
	} finally {
		gate.resolve();
		await sent;
	}
});

test("activity hints promote a queued read past 1,000 idle chats without duplicating it", async () => {
	const f = fixture();

	for (let i = 0; i < 1000; i++) f.add();
	await f.start();

	for (let i = 0; i < 1000 && f.claims.length < f.chats.length; i++) await f.clock.flush();
	await f.clock.flush();
	expect(f.claims).toHaveLength(1000);
	expect(f.manager.status()).toMatchObject({ readConnections: 8, readQueue: 992 });
	const target = f.chats.at(-1)!;
	f.message(target, "hinted message");

	for (let i = 0; i < 100; i++) {
		f.hint(target.id);
		f.hint(f.chats[0]!.id);
	}

	expect(f.manager.status()).toMatchObject({ readConnections: 8, readQueue: 992 });
	await f.clock.advance(f.reads[0]!.time + 5000 - f.clock.now());
	expect(f.reads[8]?.chat).toBe(target.id);
	expect(f.reads.filter((read) => read.chat === target.id)).toHaveLength(1);
	expect(f.stats().activeReads).toBeLessThanOrEqual(8);
	await f.clock.advance(1000);
	expect(f.submissions.some((input) => input.kind === "message" && input.chatId === target.id)).toBe(true);
	expect(f.claims).toHaveLength(1000);
});

test.each(["unavailable", "request_timeout"])("A07 first %s retries on its own deadline", async (code) => {
	const f = fixture();
	const chat = f.add();
	f.failures.set(chat.id, new CliError("Try later", code, 503));
	await f.start();
	const current = f.manager.status(chat.id).chats[0];
	expect(current?.error).toBe(code);
	const deadline = current!.retryAt!;
	expect(deadline).toBe(5100);
	f.failures.delete(chat.id);
	await f.clock.advance(deadline - f.clock.now() - 1);
	expect(f.inspectionsRead).toHaveLength(1);
	await f.clock.advance(101);
	expect(f.inspectionsRead).toHaveLength(2);
	expect(f.claims).toEqual([chat.id]);
});
