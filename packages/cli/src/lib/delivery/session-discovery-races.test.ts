import { afterEach, expect, test } from "bun:test";
import { CliError } from "@/lib/json-output";
import { sessionFixture } from "./fixtures/session-fixture";

const fixtures: ReturnType<typeof sessionFixture>[] = [];

const gates: ReturnType<typeof Promise.withResolvers<void>>[] = [];

function fixture() {
	const f = sessionFixture();
	fixtures.push(f);

	return f;
}

function gate() {
	const value = Promise.withResolvers<void>();
	gates.push(value);

	return value;
}

afterEach(async () => {
	for (const value of gates.splice(0)) value.resolve();

	for (const f of fixtures.splice(0)) {
		await f.manager.close();
		expect(f.clock.pending).toBe(0);
		expect(f.stats().activeReads).toBe(0);
	}
});

test.each(["claim", "membership"])(
	"a capability denial during %s stops all children without retries",
	async (boundary) => {
		const f = fixture();
		const retained = f.add("held receipt");
		f.add();
		await f.start();
		expect(f.stats().activeReads).toBe(1);
		expect(f.submissions).toHaveLength(1);

		const failure = new CliError(
			`Requires capability chats:${boundary === "claim" ? "send" : "read"}`,
			"http_403",
			403,
		);

		let rejected = 0;

		if (boundary === "claim") {
			f.api.claimWriter = async () => {
				rejected++;
				throw failure;
			};

			f.add();
			f.snapshot();
		} else {
			const inspect = f.api.inspectDelivery;
			f.api.inspectDelivery = async (id) => {
				if (id !== retained.id) return inspect(id);
				rejected++;
				throw failure;
			};

			f.snapshot(f.chats.filter((chat) => chat.id !== retained.id));
		}

		await f.clock.advance(100);
		expect(f.fatal).toEqual([failure]);
		expect(f.stats().activeReads).toBe(0);
		expect(() => f.manager.status()).toThrow();
		await f.clock.advance(10000);
		expect(rejected).toBe(1);
		expect(f.fatal).toEqual([failure]);
		expect(f.claims).toHaveLength(2);
		expect(f.writes).toHaveLength(0);
		expect(f.clock.pending).toBe(0);
		await expect(f.manager.send(retained.id, "closed", crypto.randomUUID())).rejects.toThrow();
	},
);

test("A12 discovery racing a provisional lookup reuses the installed child and writer", async () => {
	const f = fixture();
	await f.start();
	const chat = f.add();
	const blocked = gate();
	const inspect = f.api.inspectDelivery;
	let calls = 0;
	f.api.inspectDelivery = async (id) => {
		const result = await inspect(id);

		if (++calls === 1) await blocked.promise;

		return result;
	};

	const command = f.manager.send(chat.id, "one command", crypto.randomUUID());
	await f.clock.advance(100);
	f.snapshot();
	await f.clock.advance(100);
	expect(f.claims).toEqual([chat.id]);
	const writer = f.manager.status(chat.id).chats[0]!.writer;
	blocked.resolve();
	await command;
	expect(f.manager.status().total).toBe(1);
	expect(f.manager.status(chat.id).chats[0]!.writer).toMatchObject({ ownerId: writer!.ownerId, nextPosition: "2" });
	expect(f.claims).toEqual([chat.id]);
	expect(f.inspectionsRead).toHaveLength(2);
	expect(f.manager.status().diagnostics.lookups).toBe(0);
});

test("a provisional lookup and canonical discovery ordering preserve the same peer and writer", async () => {
	const f = fixture();
	await f.start();
	const chat = f.add();
	await f.manager.send(chat.id, "explicit first", crypto.randomUUID());
	const owner = f.manager.status(chat.id).chats[0]?.writer?.ownerId;
	expect(() => f.snapshot([{ ...chat, agentAId: chat.agentBId, agentBId: chat.agentAId }])).not.toThrow();
	expect(f.manager.status(chat.id).chats[0]).toMatchObject({ peerId: chat.agentBId, writer: { ownerId: owner } });
	expect(f.claims).toEqual([chat.id]);
});

test("A12 retirement discards older snapshot and lookup completions and releases their barriers", async () => {
	const f = fixture();
	await f.start();
	const chat = f.add();
	const blocked = gate();
	const inspect = f.api.inspectDelivery;
	let calls = 0;
	f.api.inspectDelivery = async (id) => {
		const result = await inspect(id);

		if (++calls === 1) await blocked.promise;

		return result;
	};

	const command = f.manager.send(chat.id, "obsolete", crypto.randomUUID()).catch((error) => error);
	await f.clock.advance(100);
	f.snapshot();
	await f.clock.advance(100);
	const oldTraversal = f.beginTraversal();
	f.api.stream = async function* () {
		yield* [];
		throw new CliError("Deleted", "chat_not_found", 404);
	};

	await f.clock.advance(5000);
	f.hint(chat.id);
	await f.clock.advance(100);
	expect(f.manager.status().total).toBe(0);
	expect(f.manager.status().diagnostics.retirementBarriers).toBe(1);
	f.snapshot([chat], oldTraversal);
	expect(f.manager.status().total).toBe(0);
	expect(f.manager.status().diagnostics.retirementBarriers).toBe(0);
	blocked.resolve();
	await command;
	expect(f.manager.status().total).toBe(0);
	expect(f.manager.status().diagnostics.lookups).toBe(0);
	const before = f.inspectionsRead.length;
	f.snapshot();
	expect(f.manager.status(chat.id).chats[0]?.phase).toBe("dormant");
	await f.clock.advance(100);
	expect(f.inspectionsRead).toHaveLength(before + 1);
	expect(f.manager.status(chat.id).chats[0]?.error).toBe("startup_review_required");
	expect(f.claims).toEqual([chat.id]);
	expect(f.manager.status().diagnostics.staleCompletions).toBeGreaterThanOrEqual(2);
});

test("A12 older traversals and contradictory participant metadata cannot replace current state", async () => {
	const f = fixture();
	const chat = f.add();
	f.select({ mode: "unconfigured" });
	await f.start();
	const old = f.beginTraversal();
	f.snapshot([{ ...chat, createdAt: "fresh" }]);
	f.snapshot([{ ...chat, createdAt: "old" }], old);
	expect(() => f.snapshot([{ ...chat, agentBId: crypto.randomUUID() }])).toThrow("inconsistent chat participants");
	expect(f.manager.status(chat.id).chats[0]?.peerId).toBe(chat.agentBId);
	expect(f.manager.status().diagnostics.staleCompletions).toBe(1);
	expect(f.inspectionsRead).toEqual([]);
});

test.each(["chat", "own", "peer"])(
	"fresh inspection rejects a mismatched %s identity before claiming",
	async (part) => {
		const f = fixture();
		const chat = f.add();
		const value = f.inspections.get(chat.id)!;

		if (part === "chat") value.own.streamId = value.own.streamId.replace(chat.id, crypto.randomUUID());
		else value[part].agentId = crypto.randomUUID();
		await f.start();
		expect(f.manager.status(chat.id).chats[0]).toMatchObject({ phase: "review", error: "invalid_discovery_chat" });
		expect(f.claims).toEqual([]);
	},
);

test("A16 membership prioritizes retained chats with weighted progress for omitted metadata", async () => {
	const f = fixture();
	const retained = Array.from({ length: 8 }, () => f.add("held input"));
	await f.start();
	f.select({ mode: "unconfigured" });
	const metadata = Array.from({ length: 200 }, () => f.add());
	f.snapshot();
	const blocked = gate();
	const inspect = f.api.inspectDelivery;
	const entered: string[] = [];
	f.api.inspectDelivery = async (id) => {
		entered.push(id);

		if (entered.length === 1) await blocked.promise;

		return inspect(id);
	};

	// Begin with metadata only, then omit retained children while the first check is active.
	f.snapshot(retained);
	await f.clock.advance(100);

	for (let i = 0; i < 30; i++) f.snapshot([]);
	expect(entered).toEqual([metadata[0]!.id]);
	expect(f.manager.status().diagnostics.lanes.membership).toMatchObject({ active: 1, queued: 207 });
	blocked.resolve();
	await f.clock.advance(100);
	expect(entered.slice(1, 9)).toEqual([
		retained[0]!.id,
		retained[1]!.id,
		retained[2]!.id,
		metadata[1]!.id,
		retained[3]!.id,
		retained[4]!.id,
		retained[5]!.id,
		metadata[2]!.id,
	]);

	for (let i = 0; i < 100; i++) await f.clock.flush();
	expect(entered).toHaveLength(208);
	expect(new Set(entered).size).toBe(208);
	expect(f.claims).toHaveLength(8);
});

test.each(["command", "canceled-command", "initialized"])(
	"queued membership priority follows %s transitions",
	async (transition) => {
		const f = fixture();
		f.select({ mode: "unconfigured" });

		const first = f.add(),
			ordinary = f.add(),
			target = f.add();

		await f.start();

		const membership = gate(),
			initialization = gate();

		const inspect = f.api.inspectDelivery;
		const checked: string[] = [];
		let initializing = false;
		f.api.inspectDelivery = async (id) => {
			if (id === target.id && !initializing) {
				initializing = true;
				await initialization.promise;
			} else {
				checked.push(id);

				if (id === first.id) await membership.promise;
			}

			return inspect(id);
		};

		f.snapshot([]);
		await f.clock.advance(100);
		const controller = new AbortController();
		let command: Promise<unknown> | undefined;

		if (transition === "initialized") f.select({ mode: "peers", peerProfileIds: [target.agentBId] });
		else
			command = f.manager
				.send(target.id, "foreground", crypto.randomUUID(), controller.signal)
				.catch((error) => error);
		await f.clock.advance(100);
		expect(initializing).toBe(true);

		if (transition === "canceled-command") {
			controller.abort();
			expect(await command).toMatchObject({ code: "delivery_suspended" });
		} else if (transition === "initialized") {
			initialization.resolve();
			await f.clock.advance(100);
			expect(f.claims).toEqual([target.id]);
		}

		membership.resolve();
		await f.clock.advance(100);
		expect(checked).toEqual(
			transition === "canceled-command" ? [first.id, ordinary.id, target.id] : [first.id, target.id, ordinary.id],
		);
		initialization.resolve();
		await command;
	},
);

test("A16 membership success preserves a concurrent initial retry and check backoff coalesces", async () => {
	const f = fixture();
	const chat = f.add();
	const blocked = gate();
	const inspect = f.api.inspectDelivery;
	f.api.inspectDelivery = async (id) => {
		await blocked.promise;

		return inspect(id);
	};

	await f.start();
	f.snapshot([]);
	await f.clock.advance(100);
	f.failures.set(chat.id, new CliError("Unavailable", "unavailable", 503));
	blocked.resolve();
	await f.clock.advance(100);
	const deadline = f.manager.status(chat.id).chats[0]!.retryAt!;
	f.select({ mode: "unconfigured" });
	const before = f.inspectionsRead.length;

	for (let i = 0; i < 30; i++) f.snapshot([]);
	await f.clock.advance(100);
	expect(f.inspectionsRead).toHaveLength(before);
	f.failures.delete(chat.id);
	await f.clock.advance(deadline - f.clock.now() + 100);
	expect(f.inspectionsRead).toHaveLength(before + 1);
	expect(f.manager.status(chat.id).chats[0]).toMatchObject({ error: "unavailable", retryAt: deadline });
	expect(f.claims).toEqual([]);
});

test("A16 a late membership success cannot clear a newer initialization failure", async () => {
	const f = fixture();
	const chat = f.add();
	const blocked = gate();
	const inspect = f.api.inspectDelivery;
	let calls = 0;
	f.api.inspectDelivery = async (id) => {
		if (++calls === 2) {
			const inspection = await inspect(id);
			await blocked.promise;

			return inspection;
		}

		throw new CliError("Try later", calls === 1 ? "unavailable" : "request_timeout", 503);
	};

	await f.start();
	f.snapshot([]);
	await f.clock.advance(4200);
	expect(calls).toBe(3);
	const retry = f.manager.status(chat.id).chats[0]!.retryAt;
	expect(f.manager.status(chat.id).chats[0]?.error).toBe("request_timeout");
	blocked.resolve();
	await f.clock.flush();
	expect(f.manager.status(chat.id).chats[0]).toMatchObject({ error: "request_timeout", retryAt: retry });
	expect(f.claims).toEqual([]);
});

test.each(["inspect", "claim", "recover-inspect", "recover-claim"] as const)(
	"A11 typed access loss at %s retires only that child",
	async (boundary) => {
		const f = fixture();

		const affected = f.add("held input"),
			healthy = f.add("healthy input");

		if (boundary.startsWith("recover")) await f.start();

		if (boundary.endsWith("inspect")) {
			const inspect = f.api.inspectDelivery;
			f.api.inspectDelivery = async (id) => {
				if (id === affected.id) throw new CliError("Access removed", "chat_access_denied", 403);

				return inspect(id);
			};
		} else {
			const claim = f.api.claimWriter;
			f.api.claimWriter = async (id, input) => {
				if (id === affected.id) throw new CliError("Access removed", "chat_access_denied", 403);

				return claim(id, input);
			};
		}

		if (boundary.startsWith("recover")) {
			const inspection = f.inspections.get(affected.id)!;
			await expect(
				f.manager.recover(affected.id, { owner: inspection.owner!.ownerId, tail: inspection.tail }),
			).rejects.toMatchObject({ code: "chat_access_denied", status: 403 });
		} else await f.start();
		expect(f.manager.status(affected.id).chats).toEqual([]);
		expect(f.manager.status(healthy.id).chats[0]?.state).toBe("waiting_for_ack");
		expect(f.fatal).toEqual([]);
	},
);

test.each(["inspect", "claim"] as const)("A11 an arbitrary 404 at %s is retained for review", async (boundary) => {
	const f = fixture();
	const chat = f.add();

	const fail = async () => {
		throw new CliError("Endpoint missing", "endpoint_missing", 404);
	};

	if (boundary === "inspect") f.api.inspectDelivery = fail;
	else f.api.claimWriter = fail;
	await f.start();
	await f.clock.advance(10000);
	expect(f.manager.status(chat.id).chats[0]).toMatchObject({ phase: "review", error: "endpoint_missing" });
	expect(f.manager.status().diagnostics.effects.initialize.inspections).toBe(1);
});

test.each(["send", "ack"] as const)(
	"a canceled %s cannot append after waiting behind another writer operation",
	async (command) => {
		const f = fixture();
		const chat = f.add("retained input");
		await f.start();
		const blocked = gate();
		const append = f.api.appendOperation;
		f.api.appendOperation = async (id, input) => {
			await blocked.promise;

			return append(id, input);
		};

		const first = f.manager.send(chat.id, "admitted first", crypto.randomUUID());
		await f.clock.flush();
		const controller = new AbortController();
		const batch = f.batch(chat.id);

		const second = (
			command === "send"
				? f.manager.send(chat.id, "expired second", crypto.randomUUID(), controller.signal)
				: f.manager.ack(chat.id, batch.id, batch.receipt, "expired second", controller.signal)
		).catch((error) => error);

		await f.clock.flush();
		controller.abort();
		blocked.resolve();
		await first;
		expect(await second).toMatchObject({ code: "delivery_suspended" });
		expect(f.writes.map((entry) => entry.input.message?.content)).toEqual(["admitted first"]);
		expect(f.manager.read(chat.id, batch.id, batch.receipt)).toBeDefined();
	},
);

test("A17 close cancels queued lookup and retry wakeups while retaining active effect accounting", async () => {
	const f = fixture();
	const retry = f.add();
	f.failures.set(retry.id, new CliError("Try later", "unavailable", 503));
	await f.start();

	const first = f.add(),
		second = f.add();

	const blocked = gate();
	const inspect = f.api.inspectDelivery;
	f.api.inspectDelivery = async (id) => {
		await blocked.promise;

		return inspect(id);
	};

	const one = f.manager.send(first.id, "first", crypto.randomUUID()).catch((error) => error);
	const two = f.manager.send(second.id, "second", crypto.randomUUID()).catch((error) => error);
	await f.clock.advance(100);
	let closed = false;

	const closing = f.manager.close().then(() => {
		closed = true;
	});

	await f.clock.advance(10000);
	expect(closed).toBe(false);
	expect(f.claims).toEqual([]);
	expect(f.inspectionsRead).toEqual([retry.id]);
	blocked.resolve();
	await Promise.all([closing, one, two]);
	expect(f.inspectionsRead).toEqual([retry.id, first.id]);
	expect(f.claims).toEqual([]);
	expect(f.writes).toEqual([]);
	expect(f.clock.pending).toBe(0);
});

test("A18 pagination and scheduler diagnostics report excluded, queued, retrying and reviewed children", async () => {
	const f = fixture();

	const excluded = f.add(),
		retry = f.add(),
		review = f.add();

	const background = [f.add(), f.add()],
		queued = f.add();

	f.select({ mode: "peers", peerProfileIds: [retry, review, ...background, queued].map((chat) => chat.agentBId) });
	f.failures.set(retry.id, new CliError("Try later", "unavailable", 503));
	f.failures.set(review.id, new CliError("Reset required", "chat_requires_reset", 409));
	const blocked = gate();
	const inspect = f.api.inspectDelivery;
	f.api.inspectDelivery = async (id) => {
		if (background.some((chat) => chat.id === id)) await blocked.promise;

		return inspect(id);
	};

	await f.start();
	expect(f.manager.status(excluded.id).chats[0]?.blocker).toBe("excluded");
	expect(f.manager.status(retry.id).chats[0]?.blocker).toBe("retry_wait");
	expect(f.manager.status(review.id).chats[0]?.blocker).toBe("needs_review");
	expect(f.manager.status(queued.id).chats[0]).toMatchObject({
		phase: "dormant",
		blocker: "initialization_queued",
		queue: "background",
	});
	expect(f.manager.status(undefined, 0, 2)).toMatchObject({ total: 6, nextOffset: 2 });
	expect(f.manager.status(undefined, 2, 2).chats.map((chat) => chat.chatId)).toEqual([review.id, background[0]!.id]);
	expect(f.submissions.filter((entry) => entry.kind === "notice").map((entry) => entry.chatId)).toEqual([review.id]);
	const diagnostics = f.manager.status().diagnostics;
	expect(diagnostics.lanes.background).toMatchObject({ active: 2, queued: 1 });
	expect(diagnostics.lanes.background.oldestWaitMs).toBeGreaterThanOrEqual(800);
	expect(JSON.stringify(diagnostics)).not.toMatch(/content|receipt|fencingToken|ownerId/);
});
