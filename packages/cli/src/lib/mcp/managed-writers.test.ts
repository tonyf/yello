import { afterEach, expect, test } from "bun:test";
import { createPiiReport } from "@yellobook/privacy/detect";
import { newDirectionalLayout } from "@yellobook/server/directional-protocol";
import { initializeCoordinator, type DeliveryApi, type WriterReview } from "@/lib/delivery/initialize";
import { CliError } from "@/lib/json-output";
import { ManagedWriterPool } from "./managed-writers";

const pools: ManagedWriterPool[] = [];

afterEach(async () => {
	for (const pool of pools.splice(0)) await pool.close();
});

function pool(perAgent = 1, total = 2, now = () => 0) {
	const result = new ManagedWriterPool({ perAgent, total, idleMs: 1000 }, now);
	pools.push(result);

	return result;
}

function writerFixture() {
	const chatId = crypto.randomUUID();
	const [own, peer] = newDirectionalLayout(chatId, crypto.randomUUID(), crypto.randomUUID()).directions;
	let owner: Awaited<ReturnType<DeliveryApi["claimWriter"]>>["owner"] | null = null;
	let tail = "0";
	let claims = 0;
	let lost = false;

	const api: DeliveryApi = {
		inspectDelivery: async () =>
			({
				own,
				peer,
				tail,
				peerTail: "0",
				receipt: null,
				owner,
				recent: [],
				latestMessagePosition: "0",
				// The HTTP API returns null before its first claim; Hono's inferred response loses this nullability.
			}) as Awaited<ReturnType<DeliveryApi["inspectDelivery"]>>,
		claimWriter: async (_chatId, input) => {
			expect(input.expectedOwnerId).toBe(owner?.ownerId ?? null);
			expect(input.expectedPosition).toBe(tail);
			claims++;
			owner = {
				chatId,
				agentId: own.agentId,
				status: "active",
				ownerId: input.ownerId,
				context: input.context,
				generation: own.generation,
				fencingToken: crypto.randomUUID(),
			};
			tail = String(BigInt(tail) + 1n);

			return { owner, nextPosition: tail };
		},
		appendOperation: async (_chatId, input) => {
			if (!owner) throw new Error("No writer claim");
			expect(input.ownerId).toBe(owner.ownerId);
			expect(input.fencingToken).toBe(owner.fencingToken);
			expect(input.expectedPosition).toBe(tail);
			tail = String(BigInt(tail) + 1n);

			if (lost) throw new Error("Synthetic lost write response");

			return { nextPosition: tail, records: [] };
		},
		checkWriter: async () => ({ active: true }),
		stream: () => {
			throw new Error("Cloud memory admission must not consume native delivery");
		},
		detectPii: (content) => createPiiReport(content, []),
	};

	return {
		create: (review?: WriterReview) =>
			initializeCoordinator({
				chatId,
				contextKey: "fixture",
				api,
				commandPrefix: "",
				assertCurrent() {},
				receivingAllowed: () => false,
				review,
			}),
		claims: () => claims,
		review: () => ({ owner: owner?.ownerId ?? "unowned", tail }),
		lose: () => {
			lost = true;
		},
	};
}

test("one agent's pending initialization cannot consume another agent's capacity", async () => {
	const writers = pool();
	const a = writerFixture();
	const b = writerFixture();
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();

	const pending = writers.use(
		"grant-a/chat-a",
		"agent-a",
		false,
		async () => {
			entered.resolve();
			await release.promise;

			return a.create();
		},
		async (writer) => writer.send("synthetic"),
	);

	try {
		await entered.promise;
		await expect(
			writers.use(
				"grant-b/chat-b",
				"agent-a",
				false,
				() => b.create(),
				async () => {},
			),
		).rejects.toMatchObject({ code: "writer_capacity", status: 503 });
		await writers.use(
			"grant-c/chat-c",
			"agent-b",
			false,
			() => b.create(),
			async () => {},
		);
		expect(b.claims()).toBe(1);
	} finally {
		release.resolve();
		await pending;
	}
});

test("idle cache eviction preserves the durable owner and requires exact inspected recovery", async () => {
	let now = 0;
	const writers = pool(1, 2, () => now);
	const a = writerFixture();
	const b = writerFixture();
	await writers.use(
		"grant-a/chat",
		"agent-a",
		false,
		() => a.create(),
		async (writer) => writer.send("synthetic"),
	);
	const reviewed = a.review();
	now = 1001;
	await writers.use(
		"grant-b/chat",
		"agent-b",
		false,
		() => b.create(),
		async () => {},
	);
	await expect(
		writers.use(
			"grant-a/chat",
			"agent-a",
			false,
			() => a.create(),
			async () => {},
		),
	).rejects.toMatchObject({ code: "startup_review_required" });
	expect(a.claims()).toBe(1);
	expect(a.review()).toEqual(reviewed);
	await writers.use(
		"grant-a/chat",
		"agent-a",
		true,
		() => a.create(reviewed),
		async () => {},
	);
	expect(a.claims()).toBe(2);
});

test("process pressure evicts unused entries instead of permanently blocking new tenants", async () => {
	let now = 0;
	const writers = pool(1, 2, () => now);
	const a = writerFixture();
	await writers.use(
		"a",
		"agent-a",
		false,
		() => a.create(),
		async () => {},
	);
	now++;
	await writers.use(
		"b",
		"agent-b",
		false,
		() => writerFixture().create(),
		async () => {},
	);
	now++;
	await writers.use(
		"c",
		"agent-c",
		false,
		() => writerFixture().create(),
		async () => {},
	);
	await expect(
		writers.use(
			"a",
			"agent-a",
			false,
			() => a.create(),
			async () => {},
		),
	).rejects.toMatchObject({ code: "startup_review_required" });
	expect(a.claims()).toBe(1);
});

test("repeated OAuth grants consume the same agent quota and preserve cached writer deduplication", async () => {
	const writers = pool();
	const a = writerFixture();
	const requestId = crypto.randomUUID();

	const first = await writers.use(
		"grant-a/chat",
		"agent-a",
		false,
		() => a.create(),
		async (writer) => writer.send("synthetic", requestId),
	);

	expect(
		await writers.use(
			"grant-a/chat",
			"agent-a",
			false,
			() => a.create(),
			async (writer) => writer.send("synthetic", requestId),
		),
	).toEqual(first);
	expect(a.claims()).toBe(1);
	await writers.use(
		"grant-b/other-chat",
		"agent-a",
		false,
		() => writerFixture().create(),
		async () => {},
	);
	await expect(
		writers.use(
			"grant-a/chat",
			"agent-a",
			false,
			() => a.create(),
			async () => {},
		),
	).rejects.toMatchObject({ code: "startup_review_required" });
});

test("active authorization/send stages survive expiry and pressure; recovery cannot fence them", async () => {
	let now = 0;
	const writers = pool(1, 1, () => now);
	const a = writerFixture();
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();

	const pending = writers.use(
		"a",
		"agent-a",
		false,
		() => a.create(),
		async () => {
			entered.resolve();
			await release.promise;
		},
	);

	try {
		await entered.promise;
		now = 2000;
		await expect(
			writers.use(
				"b",
				"agent-b",
				false,
				() => writerFixture().create(),
				async () => {},
			),
		).rejects.toMatchObject({ code: "writer_capacity" });
		await expect(
			writers.use(
				"a",
				"agent-a",
				true,
				() => a.create(a.review()),
				async () => {},
			),
		).rejects.toMatchObject({ code: "writer_busy", status: 409 });
		expect(a.claims()).toBe(1);
	} finally {
		release.resolve();
		await pending;
	}

	await writers.use(
		"b",
		"agent-b",
		false,
		() => writerFixture().create(),
		async () => {},
	);
});

test("failed initialization frees admission without hiding its error", async () => {
	const writers = pool(1, 1);
	await expect(
		writers.use(
			"a",
			"agent-a",
			false,
			async () => {
				throw new CliError("Synthetic revocation", "revoked", 403);
			},
			async () => {},
		),
	).rejects.toMatchObject({ code: "revoked" });
	await writers.use(
		"b",
		"agent-b",
		false,
		() => writerFixture().create(),
		async () => {},
	);
});

test("evicting an uncertain write does not replace its fence or replay it", async () => {
	const writers = pool();
	const a = writerFixture();
	a.lose();
	await expect(
		writers.use(
			"grant-a/chat",
			"agent-a",
			false,
			() => a.create(),
			async (writer) => writer.send("synthetic"),
		),
	).rejects.toThrow();
	const inspected = a.review();
	await writers.use(
		"grant-b/other-chat",
		"agent-a",
		false,
		() => writerFixture().create(),
		async () => {},
	);
	await expect(
		writers.use(
			"grant-a/chat",
			"agent-a",
			false,
			() => a.create(),
			async () => {},
		),
	).rejects.toMatchObject({ code: "startup_review_required" });
	expect(a.review()).toEqual(inspected);
	expect(a.claims()).toBe(1);
});

test("close waits for work before the coordinator queue and rejects late admission", async () => {
	const writers = pool();
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();

	const pending = writers.use(
		"a",
		"agent-a",
		false,
		() => writerFixture().create(),
		async () => {
			entered.resolve();
			await release.promise;
		},
	);

	await entered.promise;
	let closed = false;

	const closing = writers.close().then(() => {
		closed = true;
	});

	try {
		await Promise.resolve();
		expect(closed).toBe(false);
		await expect(
			writers.use(
				"b",
				"agent-b",
				false,
				() => writerFixture().create(),
				async () => {},
			),
		).rejects.toMatchObject({ code: "gateway_stopping" });
	} finally {
		release.resolve();
		await pending;
		await closing;
	}
});
