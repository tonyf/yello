import { afterEach, expect, spyOn, test } from "bun:test";
import { CliError } from "@/lib/json-output";
import { CodexThreadNotListed } from "./codex";
import { DeliveryCoordinator } from "./coordinator";
import { ChatDiscovery } from "./discovery";
import { DeliveryFailure } from "./errors";
import { sessionFixture } from "./fixtures/session-fixture";

const fixtures: ReturnType<typeof sessionFixture>[] = [];

afterEach(async () => {
	while (fixtures.length) {
		const f = fixtures.pop()!;
		await f.manager.close();
		expect(f.stats().activeReads).toBe(0);
		expect(f.clock.pending).toBe(0);
	}
});

function fixture(options: Parameters<typeof sessionFixture>[0] = {}) {
	const f = sessionFixture(options);
	fixtures.push(f);

	return f;
}

test.each(["connection", "adapter"])("discovery upgrade notices wait for %s readiness", async (gate) => {
	let connected = gate !== "connection",
		ready = gate !== "adapter",
		attempts = 0;

	const f = fixture({ connectionReady: () => connected, discovery: (options) => new ChatDiscovery(options) });
	f.api.discoveryPage = async () => {
		throw new CliError("Older server", "http_404", 404);
	};

	f.api.discoveryEvents = async function* () {
		yield await Promise.reject(new CliError("Older server", "http_404", 404));
	};

	const submit = f.adapter.submit;
	f.adapter.ready = async () => ready;
	f.adapter.submit = async (...args) => {
		attempts++;

		if (!connected || !ready) throw new CodexThreadNotListed();

		return submit(...args);
	};

	await f.start();
	await f.clock.advance(10000);
	expect(attempts).toBe(0);
	expect(f.fatal).toEqual([]);
	expect(f.manager.status()).toMatchObject({ connection: "pending", discovery: { state: "server_upgrade_required" } });
	connected = ready = true;
	await f.clock.advance(2000);
	expect(f.submissions).toHaveLength(1);
	expect(f.submissions[0]).toMatchObject({
		kind: "notice",
		content: expect.stringContaining("server_upgrade_required"),
	});
	await f.clock.advance(30000);
	expect(attempts).toBe(1);
	expect(f.fatal).toEqual([]);
});

test.each([100, 30000])(
	"T11 capacity waiting performs zero further reads across hints and %s ms sweeps",
	async (sweepMs) => {
		const f = fixture({ bufferLimit: 100, sweepMs });

		const a = f.add("a".repeat(80)),
			b = f.add("b".repeat(80));

		await f.start();
		expect(f.manager.status(b.id).chats[0]).toMatchObject({
			blocker: "capacity_wait",
			scanPosition: "0",
			watermark: "0",
		});
		const reads = f.reads.filter((read) => read.chat === b.id).length;
		expect(reads).toBe(1);

		for (let i = 0; i < 10; i++) {
			f.hint(b.id);
			f.snapshot();
			await f.clock.advance(30000);
		}

		expect(f.reads.filter((read) => read.chat === b.id)).toHaveLength(reads);
		expect(f.claims).toHaveLength(2);
		expect(f.writes).toHaveLength(0);
		const batch = f.batch(a.id);
		await f.manager.ack(a.id, batch.id, batch.receipt);
		await f.clock.advance(1000);
		expect(f.submissions.some((input) => input.kind === "message" && input.chatId === b.id)).toBe(true);
		expect(f.reads.filter((read) => read.chat === b.id).map((read) => read.position)).toEqual(["0", "0"]);
		expect(f.claims).toHaveLength(2);
	},
);

test("T12 a partial batch seals while capacity blocked and releases grants fairly on duplicate ACK", async () => {
	const f = fixture({ bufferLimit: 100 });
	const a = f.add("a".repeat(30));
	f.message(a, "a".repeat(80));
	await f.start();
	const b = f.add("b".repeat(20));
	f.snapshot();
	await f.clock.advance(1000);
	expect(f.manager.status(a.id).chats[0]).toMatchObject({ blocker: "capacity_wait", pending: { messages: 1 } });
	expect(f.submissions.filter((input) => input.kind === "message")).toHaveLength(1);
	const batch = f.batch(a.id);
	await Promise.all([f.manager.ack(a.id, batch.id, batch.receipt), f.manager.ack(a.id, batch.id, batch.receipt)]);
	expect(f.writes).toHaveLength(1);
	// Grant notifications may already have resumed reads before both ACK promises settle.
	const capacity = f.manager.status();
	expect(capacity.bufferedBytes + capacity.reservedBytes).toBe(100);
	await f.clock.advance(1000);
	expect(f.manager.status()).toMatchObject({ bufferedBytes: 100, reservedBytes: 0 });
	expect(f.submissions.filter((input) => input.kind === "message")).toHaveLength(3);
	expect(f.reads.filter((read) => read.chat === a.id).map((read) => read.position)).toEqual(["0", "1"]);
	expect(f.claims).toEqual([a.id, b.id]);
});

test("T12 excluding unseen content and retiring a presented child release content and grants", async () => {
	const f = fixture({ bufferLimit: 100 });

	const a = f.add("a".repeat(80)),
		b = f.add("b".repeat(80));

	await f.start();
	f.failures.set(a.id, new CliError("Deleted", "chat_not_found", 404));
	f.snapshot([b]);
	await f.clock.advance(1000);
	expect(f.manager.status(a.id).chats).toHaveLength(0);
	expect(f.manager.status()).toMatchObject({ bufferedBytes: 80, reservedBytes: 0 });
	expect(f.submissions.some((input) => input.kind === "message" && input.chatId === b.id)).toBe(true);
	expect(f.writes).toHaveLength(0);
});

test("T13 transient omission revalidation retains receipts until a typed deletion retires the child", async () => {
	const f = fixture();

	const a = f.add("retained"),
		b = f.add("unrelated");

	await f.start();
	const batch = f.batch(a.id);
	f.failures.set(a.id, new CliError("Try later", "unavailable", 503));
	f.snapshot([b]);
	await f.clock.flush();
	expect(f.manager.read(a.id, batch.id, batch.receipt).id).toBe(batch.id);
	const inspected = f.inspectionsRead.filter((id) => id === a.id).length;
	f.failures.set(a.id, new CliError("Deleted", "chat_not_found", 404));

	for (let i = 0; i < 4; i++) {
		f.snapshot([b]);
		await f.clock.advance(1000);
	}

	expect(f.inspectionsRead.filter((id) => id === a.id)).toHaveLength(inspected);
	await f.clock.advance(1000);
	f.snapshot([b]);
	await f.clock.flush();
	expect(f.manager.status(a.id).chats).toHaveLength(0);
	expect(() => f.manager.read(a.id, batch.id, batch.receipt)).toThrow("no active coordinator");
	expect(f.manager.status(b.id).chats).toHaveLength(1);
	expect(f.submissions.filter((input) => input.kind === "notice")).toHaveLength(0);
});

test("T13 retirement cancels a reviewed writer notice already preparing input", async () => {
	const f = fixture(),
		gate = Promise.withResolvers<void>();

	const a = f.add(),
		b = f.add("unrelated");

	Object.assign(f.inspections.get(a.id)!, { owner: { ownerId: "other", context: "codex:other" }, tail: "1" });
	const submit = f.adapter.submit;
	f.adapter.submit = async (input, options) => {
		if (input.kind === "notice") await gate.promise;

		return submit(input, options);
	};

	try {
		await f.start();
		f.failures.set(a.id, new CliError("Deleted", "chat_not_found", 404));
		f.snapshot([b]);
		await f.clock.flush();
		expect(f.manager.status(a.id).chats).toHaveLength(0);
	} finally {
		gate.resolve();
	}

	await f.clock.advance(1000);
	expect(f.submissions.filter((input) => input.kind === "notice")).toHaveLength(0);
	expect(f.submissions.some((input) => input.kind === "message" && input.chatId === b.id)).toBe(true);
});

test("T14 a late old read cannot resurrect a retired instance; rediscovery checks access again", async () => {
	const f = fixture(),
		gate = Promise.withResolvers<void>();

	const a = f.add("old message");
	const stream = f.api.stream.bind(f.api);
	let first = true;
	f.api.stream = async function* (...args: Parameters<typeof stream>) {
		if (first) {
			first = false;
			await gate.promise;
			yield { entry: f.records.get(a.id)![0]! };
		} else yield* stream(...args);
	} as typeof f.api.stream;

	try {
		await f.start();
		f.failures.set(a.id, new CliError("Deleted", "chat_not_found", 404));
		f.snapshot([]);
		await f.clock.flush();
		expect(f.manager.status().total).toBe(0);
		const before = f.inspectionsRead.length;
		f.failures.delete(a.id);
		f.snapshot([a]);
		await f.clock.advance(1000);
		expect(f.inspectionsRead.length).toBeGreaterThan(before);
		expect(f.manager.status(a.id).chats[0]?.state).toBe("startup_review_required");
	} finally {
		gate.resolve();
	}

	await f.clock.flush();
	expect(f.claims).toEqual([a.id]);
	expect(f.submissions.filter((input) => input.kind === "message")).toHaveLength(0);
	expect(f.fatal).toHaveLength(0);
	expect(f.manager.status().diagnostics.staleCompletions).toBeGreaterThan(0);
});

test("T08/T09 a drain timeout remains gated, then permits another explicit recovery after settlement", async () => {
	const f = fixture({ drainTimeoutMs: 500 }),
		gate = Promise.withResolvers<void>();

	const a = f.add("pending");
	await f.start();

	const batch = f.batch(a.id),
		append = f.api.appendOperation.bind(f.api);

	f.api.appendOperation = async (...args) => {
		const result = await append(...args);
		await gate.promise;

		return result;
	};

	const sent = f.manager.send(a.id, "in flight", crypto.randomUUID());
	await f.clock.flush();
	const inspection = f.inspections.get(a.id)!;
	const review = { owner: inspection.owner!.ownerId, tail: inspection.tail };
	const recovery = f.manager.recover(a.id, review).catch((error: CliError) => error.code);
	await f.clock.advance(500);
	expect(await recovery).toBe("recovery_drain_pending");
	expect(f.manager.read(a.id, batch.id, batch.receipt).id).toBe(batch.id);
	await expect(f.manager.ack(a.id, batch.id, batch.receipt)).rejects.toMatchObject({ code: "recovery_in_progress" });
	await expect(f.manager.recover(a.id, review)).rejects.toMatchObject({ code: "recovery_in_progress" });
	await f.clock.advance(10000);
	expect(f.claims).toHaveLength(1);
	gate.resolve();
	await sent;
	await f.clock.flush();
	await expect(f.manager.send(a.id, "still gated", crypto.randomUUID())).rejects.toMatchObject({
		code: "recovery_in_progress",
	});
	await f.manager.recover(a.id, review);
	expect(f.claims).toHaveLength(2);
	expect(() => f.manager.read(a.id, batch.id, batch.receipt)).toThrow(
		expect.objectContaining({ code: "invalid_receipt_handle" }),
	);
});

test("T10 read completion and hints do not clear or bypass a presentation retry deadline", async () => {
	const f = fixture({ sweepMs: 100 }),
		a = f.add("same batch");

	const submit = f.adapter.submit;

	let calls = 0,
		failedAt = 0;

	f.adapter.submit = async (input, options) => {
		if (++calls === 1) {
			failedAt = f.clock.now();

			return { kind: "rejected", failure: new DeliveryFailure("Busy", "native_busy", "retry") };
		}

		return submit(input, options);
	};

	await f.start();
	const batch = f.manager.status(a.id).chats[0]?.pending;
	expect(batch?.attempts).toBe(0);

	for (let i = 0; i < 10; i++) {
		f.snapshot();
		f.hint(a.id);
	}

	await f.clock.advance(failedAt + 4999 - f.clock.now());
	expect(calls).toBe(1);
	expect(f.manager.status(a.id).chats[0]?.error).toBe("native_busy");
	await f.clock.advance(101);
	expect(calls).toBe(2);
	expect(f.batch(a.id).id).toBe(batch!.batchId);
	expect(f.manager.status(a.id).chats[0]?.pending?.attempts).toBe(1);
	expect(f.claims).toHaveLength(1);
});

test("T05 cold connection does not claim early; the first input has an immediate ACK route", async () => {
	let connected = false;
	const f = fixture({ connectionReady: () => connected });
	const a = f.add("immediate ack");
	let ack: Promise<unknown> | undefined;
	f.adapter.submit = async (input, options) => {
		await options?.beforeWrite?.();

		if (input.kind !== "message") throw new Error("Expected message");
		const receipt = /--receipt (\S+)/.exec(input.content)![1]!;
		expect(f.manager.read(a.id, input.batchId, receipt).id).toBe(input.batchId);
		ack = f.manager.ack(a.id, input.batchId, receipt);

		return { kind: "success" };
	};

	await f.start();
	expect(f.stats().readiness).toBe(0);
	expect(f.claims).toHaveLength(0);
	connected = true;
	f.manager.nativeChanged();
	await f.clock.advance(300);
	expect(ack).toBeDefined();
	await ack;
	expect(f.writes).toHaveLength(1);
	expect(f.manager.status().bufferedBytes).toBe(0);
});

test("T18 status and normal waits contain no message bodies or receipt handles", async () => {
	const f = fixture({ bufferLimit: 100 });

	const a = f.add("message-secret-sentinel".repeat(3)),
		b = f.add("b".repeat(80));

	await f.start();

	const batch = f.batch(a.id),
		output = JSON.stringify(f.manager.status());

	expect(output).not.toContain("message-secret-sentinel");
	expect(output).not.toContain(batch.receipt);
	expect(f.manager.status(b.id).chats[0]?.blocker).toBe("capacity_wait");
	expect(f.submissions.filter((input) => input.kind === "notice")).toHaveLength(0);
});

test("T09 an uncertain append with HTTP 503 enters review and cannot retry on hints or commands", async () => {
	const f = fixture({ sweepMs: 100 }),
		a = f.add("original receipt");

	await f.start();
	const append = f.api.appendOperation.bind(f.api);
	f.api.appendOperation = async (...args) => {
		await append(...args);
		throw new CliError("Response lost", "unavailable", 503);
	};

	await expect(f.manager.send(a.id, "uncertain", crypto.randomUUID())).rejects.toMatchObject({
		code: "delivery_outcome_unknown",
	});
	expect(f.manager.status(a.id).chats[0]).toMatchObject({ phase: "review", review: "mutation-uncertain" });
	await f.clock.advance(20000);
	f.hint(a.id);
	await expect(f.manager.send(a.id, "must not write", crypto.randomUUID())).rejects.toMatchObject({
		code: "writer_requires_inspection",
	});
	const batch = f.batch(a.id);
	await expect(f.manager.ack(a.id, batch.id, batch.receipt)).rejects.toMatchObject({
		code: "writer_requires_inspection",
	});
	expect(f.writes).toHaveLength(1);
	expect(f.claims).toHaveLength(1);
});

test("T09 late replacement claim success after close cannot publish or discard its drain", async () => {
	const f = fixture(),
		gate = Promise.withResolvers<void>(),
		a = f.add("old receipt");

	await f.start();
	const claim = f.api.claimWriter.bind(f.api);
	f.api.claimWriter = async (...args) => {
		const result = await claim(...args);
		await gate.promise;

		return result;
	};

	const inspection = f.inspections.get(a.id)!;

	const recovery = f.manager
		.recover(a.id, { owner: inspection.owner!.ownerId, tail: inspection.tail })
		.catch(() => "invalidated");

	await f.clock.flush();
	expect(f.claims).toHaveLength(2);
	let closed = false;

	const closing = f.manager.close().then(() => {
		closed = true;
	});

	await f.clock.flush();
	expect(closed).toBe(false);
	gate.resolve();
	expect(await recovery).toBe("invalidated");
	await closing;
	expect(f.submissions.filter((input) => input.kind === "message")).toHaveLength(1);
	expect(() => f.manager.status()).toThrow();
});

test("T08 an admitted native preparation drains before recovery inspection", async () => {
	const f = fixture(),
		gate = Promise.withResolvers<void>(),
		a = f.add("preparing");

	const submit = f.adapter.submit;
	let prepared = false;
	f.adapter.submit = async (input, options) => {
		prepared = true;
		await gate.promise;

		return submit(input, options);
	};

	await f.start();
	expect(prepared).toBe(true);
	const inspection = f.inspections.get(a.id)!;
	const before = f.inspectionsRead.length;
	const recovery = f.manager.recover(a.id, { owner: inspection.owner!.ownerId, tail: inspection.tail });
	await f.clock.flush();
	expect(f.inspectionsRead).toHaveLength(before);
	await expect(f.manager.send(a.id, "too late", crypto.randomUUID())).rejects.toMatchObject({
		code: "recovery_in_progress",
	});
	gate.resolve();
	await recovery;
	expect(f.inspectionsRead.length).toBe(before + 1);
	expect(f.claims).toHaveLength(2);
	expect(f.submissions).toHaveLength(0);
});

test("T16 a removed coordinator retains its byte accounting until an admitted ACK settles", async () => {
	const f = fixture({ bufferLimit: 100 }),
		gate = Promise.withResolvers<void>();

	const a = f.add("a".repeat(80)),
		b = f.add("b".repeat(80));

	await f.start();

	const append = f.api.appendOperation.bind(f.api),
		batch = f.batch(a.id);

	f.api.appendOperation = async (...args) => {
		const result = await append(...args);
		await gate.promise;

		return result;
	};

	const ack = f.manager.ack(a.id, batch.id, batch.receipt);
	await f.clock.flush();
	f.failures.set(a.id, new CliError("Gone", "chat_not_found", 404));
	f.snapshot([b]);
	await f.clock.flush();
	expect(f.manager.status(a.id).chats).toHaveLength(0);
	expect(f.manager.status().bufferedBytes).toBe(80);
	await f.clock.advance(1000);
	expect(f.reads.filter((read) => read.chat === b.id)).toHaveLength(1);
	gate.resolve();
	await ack;
	await f.clock.advance(1000);
	expect(f.submissions.some((input) => input.kind === "message" && input.chatId === b.id)).toBe(true);
	expect(f.manager.status().bufferedBytes).toBe(80);
});

test.each(["before-claim", "during-claim", "before-input", "after-input"] as const)(
	"T06 pause at %s preserves writer and valid receipts",
	async (stage) => {
		const f = fixture(),
			a = f.add("pause boundary"),
			gate = Promise.withResolvers<void>();

		const claim = f.api.claimWriter.bind(f.api),
			submit = f.adapter.submit;

		if (stage === "before-claim") f.select({ mode: "all" }, true);

		if (stage === "during-claim")
			f.api.claimWriter = async (...args) => {
				const result = await claim(...args);
				await gate.promise;

				return result;
			};

		if (stage === "before-input")
			f.adapter.submit = async (input, options) => {
				await gate.promise;

				return submit(input, options);
			};

		try {
			await f.start();
			const batch = stage === "after-input" ? f.batch(a.id) : undefined;
			f.select({ mode: "all" }, true);
			gate.resolve();
			await f.clock.advance(1000);
			expect(f.claims).toHaveLength(stage === "before-claim" ? 0 : 1);
			expect(f.submissions).toHaveLength(stage === "after-input" ? 1 : 0);

			if (batch) {
				expect(f.manager.read(a.id, batch.id, batch.receipt).id).toBe(batch.id);
				await f.manager.ack(a.id, batch.id, batch.receipt);
			}

			f.select({ mode: "all" });
			await f.clock.advance(1000);
			expect(f.claims).toHaveLength(1);
			expect(f.submissions).toHaveLength(1);
		} finally {
			gate.resolve();
		}
	},
);

test.each(["stale-review", "inspection-failure"])(
	"T07 %s preserves the original receipt without a claim",
	async (failure) => {
		const f = fixture(),
			a = f.add("retained receipt");

		await f.start();

		const batch = f.batch(a.id),
			inspection = f.inspections.get(a.id)!;

		const review = { owner: inspection.owner!.ownerId, tail: failure === "stale-review" ? "999" : inspection.tail };

		if (failure === "inspection-failure") f.failures.set(a.id, new CliError("Unavailable", "unavailable", 503));
		await expect(f.manager.recover(a.id, review)).rejects.toThrow();
		expect(f.claims).toHaveLength(1);
		expect(f.manager.read(a.id, batch.id, batch.receipt).id).toBe(batch.id);
		f.failures.delete(a.id);
		await f.manager.ack(a.id, batch.id, batch.receipt);
		expect(f.writes).toHaveLength(1);
	},
);

test("T15 terminal native failure closes admission before queued messages and notices execute", async () => {
	const f = fixture(),
		gate = Promise.withResolvers<void>();

	for (let i = 0; i < 6; i++) f.add("queued message");
	const review = f.add();
	Object.assign(f.inspections.get(review.id)!, { owner: { ownerId: "other", context: "codex:other" }, tail: "1" });
	let submissions = 0;
	f.adapter.submit = async () => {
		submissions++;
		await gate.promise;

		return { kind: "rejected", failure: new DeliveryFailure("Host lost", "native_closed", "stop") };
	};

	try {
		await f.start();
		expect(submissions).toBe(1);
		const claims = f.claims.length;
		gate.resolve();
		await f.clock.advance(1000);
		expect(submissions).toBe(1);
		expect(f.claims).toHaveLength(claims);
		expect(f.fatal).toHaveLength(1);
		expect(() => f.manager.status()).toThrow();
	} finally {
		gate.resolve();
	}
});

test("T08 recovery closes known-child admission synchronously before its first await", async () => {
	const f = fixture(),
		a = f.add("pending receipt");

	await f.start();

	const batch = f.batch(a.id),
		inspection = f.inspections.get(a.id)!;

	const recovery = f.manager.recover(a.id, { owner: inspection.owner!.ownerId, tail: inspection.tail });
	const ack = f.manager.ack(a.id, batch.id, batch.receipt);
	await expect(ack).rejects.toMatchObject({ code: "recovery_in_progress" });
	await recovery;
	expect(f.writes).toHaveLength(0);
});

test.each([
	["ack", "receipt_capacity"],
	["send", "send_request_capacity"],
] as const)(
	"%s capacity exhaustion retains receipts, enters review, and leaves other chats active",
	async (operation, code) => {
		const f = fixture(),
			a = f.add("retained receipt"),
			b = f.add("unrelated chat");

		await f.start();
		const batch = f.batch(a.id);

		const failure = spyOn(DeliveryCoordinator.prototype, operation).mockRejectedValueOnce(
			new CliError("Review and restart", code),
		);

		try {
			const command =
				operation === "ack"
					? f.manager.ack(a.id, batch.id, batch.receipt)
					: f.manager.send(a.id, "capacity reached", crypto.randomUUID());

			await expect(command).rejects.toMatchObject({ code });
		} finally {
			failure.mockRestore();
		}

		expect(f.manager.status(a.id).chats[0]).toMatchObject({ phase: "review", error: code });
		expect(f.manager.read(a.id, batch.id, batch.receipt).id).toBe(batch.id);
		await f.clock.advance(1000);
		expect(
			f.submissions.some(
				(input) => input.kind === "notice" && input.chatId === a.id && input.content.includes(code),
			),
		).toBe(true);
		const other = f.batch(b.id);
		await f.manager.ack(b.id, other.id, other.receipt);
		expect(f.writes).toHaveLength(1);
		const inspection = f.inspections.get(a.id)!;
		await f.manager.recover(a.id, { owner: inspection.owner!.ownerId, tail: inspection.tail });
		await f.clock.advance(1000);
		expect(f.manager.status(a.id).chats[0]?.error).toBeUndefined();
		const recovered = f.batch(a.id);
		await f.manager.ack(a.id, recovered.id, recovered.receipt);
		expect(f.writes).toHaveLength(2);
	},
);

test("discovered inspection failures remain visible until explicit reviewed recovery", async () => {
	const f = fixture(),
		blocked = f.add("message after repair"),
		healthy = f.add("healthy message");

	f.failures.set(blocked.id, new CliError("Storage unavailable", "chat_requires_reset", 409));

	await f.start();

	expect(f.manager.status(blocked.id).chats[0]).toMatchObject({
		chatId: blocked.id,
		peerId: blocked.agentBId,
		phase: "review",
		review: "unclaimed",
		error: "chat_requires_reset",
		blocker: "needs_review",
	});
	expect(f.manager.status().total).toBe(2);
	expect(f.claims).toEqual([healthy.id]);
	expect(
		f.submissions.some(
			(input) =>
				input.kind === "notice" && input.chatId === blocked.id && input.content.includes("chat_requires_reset"),
		),
	).toBe(true);
	const batch = f.batch(healthy.id);
	await f.manager.ack(healthy.id, batch.id, batch.receipt);

	const inspections = f.inspectionsRead.filter((id) => id === blocked.id).length;

	for (let i = 0; i < 10; i++) {
		f.snapshot();
		f.hint(blocked.id);
		await f.clock.advance(1000);
	}

	expect(f.inspectionsRead.filter((id) => id === blocked.id)).toHaveLength(inspections);
	expect(f.fatal).toHaveLength(0);

	f.failures.delete(blocked.id);
	f.snapshot();
	await f.clock.advance(1000);
	expect(f.manager.status(blocked.id).chats[0]?.phase).toBe("review");
	expect(f.claims).toEqual([healthy.id]);
	await f.manager.recover(blocked.id, { owner: "unowned", tail: "0" });
	await f.clock.advance(1000);
	expect(f.manager.status(blocked.id).chats[0]?.error).toBeUndefined();
	const recovered = f.batch(blocked.id);
	await f.manager.ack(blocked.id, recovered.id, recovered.receipt);
	expect(f.writes.map((write) => write.chat)).toEqual([healthy.id, blocked.id]);
});

test.each([
	["unavailable", 503],
	["request_timeout", undefined],
] as const)("initial %s inspection failures retry without rediscovery", async (code, status) => {
	const f = fixture(),
		chat = f.add("available later");

	f.failures.set(chat.id, new CliError("Lookup failed", code, status));
	await f.start();
	expect(f.manager.status(chat.id).chats[0]?.error).toBe(code);
	expect(f.submissions).toHaveLength(0);
	const inspected = f.inspectionsRead.length;
	await f.clock.advance(3000);
	expect(f.inspectionsRead).toHaveLength(inspected);
	f.failures.delete(chat.id);
	await f.clock.advance(2000);
	expect(f.manager.status(chat.id).chats[0]?.state).toBe("waiting_for_ack");
	expect(f.fatal).toHaveLength(0);
});

test.each(["initialization", "recovery"] as const)(
	"deletion during %s retires only the deleted chat",
	async (stage) => {
		const f = fixture(),
			deleted = f.add("deleted chat message"),
			healthy = f.add("healthy chat message");

		if (stage === "recovery") await f.start();

		const claim = f.api.claimWriter.bind(f.api);
		let rejectedClaims = 0;
		f.api.claimWriter = async (...args) => {
			if (args[0] === deleted.id) {
				rejectedClaims++;
				const error = new CliError("Deleted", "chat_not_found", 404);
				f.failures.set(deleted.id, error);
				throw error;
			}

			return claim(...args);
		};

		if (stage === "initialization") await f.start();
		else {
			const inspection = f.inspections.get(deleted.id);

			if (!inspection?.owner) throw new Error("Expected the initial writer");
			await expect(
				f.manager.recover(deleted.id, { owner: inspection.owner.ownerId, tail: inspection.tail }),
			).rejects.toMatchObject({ code: "chat_not_found", status: 404 });
		}

		expect(rejectedClaims).toBe(1);
		expect(f.manager.status(deleted.id).chats).toHaveLength(0);
		f.snapshot([healthy]);
		f.hint(deleted.id);
		await f.clock.advance(1000);
		expect(rejectedClaims).toBe(1);
		expect(f.submissions.filter((input) => input.kind === "notice")).toHaveLength(0);
		const batch = f.batch(healthy.id);
		await f.manager.ack(healthy.id, batch.id, batch.receipt);
		expect(f.writes.map((write) => write.chat)).toEqual([healthy.id]);
		expect(f.fatal).toHaveLength(0);
	},
);
