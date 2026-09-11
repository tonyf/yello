import { expect, test } from "bun:test";
import { CliError } from "@/lib/json-output";
import { SessionLifecycle } from "./session-lifecycle";

type Target = { identity: string; legacy: boolean };

type Resource = { id: number; target: Target; starts: number; stops: number };

const modern = (identity = "a"): Target => ({ identity, legacy: false });

const legacy = (identity = "a"): Target => ({ identity, legacy: true });

async function flush() {
	for (let i = 0; i < 30; i++) await Promise.resolve();
}

function fixture() {
	const resources: Resource[] = [];
	const preparing: Target[] = [];

	let preparation = Promise.resolve(),
		closing = Promise.resolve();

	let invalid = false,
		failPrepare = false,
		failClose = false;

	const owner: SessionLifecycle<Target, Resource> = new SessionLifecycle({
		same: (a, b) => a.identity === b.identity && a.legacy === b.legacy,
		legacy: (target) => target.legacy,
		validate: () => {
			if (invalid) throw new CliError("Changed", "assignment_changed");
		},
		prepare: async (target) => {
			preparing.push(target);
			await preparation;

			if (failPrepare) throw new CliError("Try again", "request_timeout");
			const resource = { id: resources.length, target, starts: 0, stops: 0 };
			resources.push(resource);

			return resource;
		},
		start: (resource) => {
			const state = owner.snapshot();
			expect(state.phase).toBe("active");

			if (state.phase !== "active") throw new Error("No immediate ACK route");
			expect(state.resource).toBe(resource);
			resource.starts++;
		},
		stop: async (resource) => {
			resource.stops++;
			await closing;

			if (failClose) throw new Error("cleanup failed");
		},
	});

	return {
		owner,
		resources,
		preparing,
		prepareWith: (promise: Promise<void>) => {
			preparation = promise;
		},
		closeWith: (promise: Promise<void>) => {
			closing = promise;
		},
		invalidate: () => {
			invalid = true;
		},
		failPrepare: (value: boolean) => {
			failPrepare = value;
		},
		failClose: () => {
			failClose = true;
		},
	};
}

test("T01 pending binds coalesce; the same identity retries after preparation fails", async () => {
	const f = fixture(),
		gate = Promise.withResolvers<void>();

	f.prepareWith(gate.promise);
	f.owner.bind(modern());
	await flush();

	for (let i = 0; i < 10; i++) f.owner.bind(modern());
	expect(f.preparing).toHaveLength(1);
	f.failPrepare(true);
	gate.resolve();
	await f.owner.settled();
	expect(f.owner.snapshot().phase).toBe("failed");
	f.failPrepare(false);
	f.owner.bind(modern());
	await f.owner.settled();
	expect(f.preparing).toHaveLength(2);
	expect(f.resources[0]?.starts).toBe(1);
	await f.owner.close();
	expect(f.resources[0]?.stops).toBe(1);
});

test.each([modern("b"), legacy()])("T02/T03 stale preparation is disposed before replacement %j", async (target) => {
	const f = fixture(),
		gate = Promise.withResolvers<void>(),
		drain = Promise.withResolvers<void>();

	f.prepareWith(gate.promise);
	f.closeWith(drain.promise);
	f.owner.bind(modern());
	await flush();
	f.owner.bind(target);
	gate.resolve();
	await flush();
	expect(f.owner.snapshot().phase).toBe("draining");
	expect(f.resources[0]).toMatchObject({ starts: 0, stops: 1 });
	expect(f.preparing).toHaveLength(1);
	drain.resolve();
	await f.owner.settled();
	expect(f.owner.snapshot().phase).toBe(target.legacy ? "legacy" : "active");
	expect(f.owner.diagnostics().staleCompletions).toBe(1);
	expect(f.resources.filter((resource) => resource.starts > 0)).toHaveLength(target.legacy ? 0 : 1);
	await f.owner.close();
});

test("T03 legacy waits for active manager cleanup; repeated replacement keeps the same drain", async () => {
	const f = fixture(),
		drain = Promise.withResolvers<void>();

	f.owner.bind(modern());
	await f.owner.settled();
	f.closeWith(drain.promise);
	f.owner.bind(legacy());
	const epoch = f.owner.snapshot().epoch;
	f.owner.bind(modern("b"));
	f.owner.bind(legacy("c"));
	expect(f.owner.snapshot().epoch).toBe(epoch);
	expect(f.resources[0]?.stops).toBe(1);
	drain.resolve();
	await f.owner.settled();
	expect(f.owner.snapshot()).toMatchObject({ phase: "legacy", target: legacy("c") });
	expect(f.preparing).toHaveLength(1);
	f.owner.bind(modern("c"));
	await f.owner.settled();
	expect(f.preparing).toHaveLength(2);
	await f.owner.close();
});

test("T02 authority is revalidated after resource construction", async () => {
	const f = fixture(),
		gate = Promise.withResolvers<void>();

	f.prepareWith(gate.promise);
	f.owner.bind(modern());
	await flush();
	f.invalidate();
	gate.resolve();
	await f.owner.settled();
	expect(f.owner.snapshot()).toMatchObject({ phase: "failed", code: "assignment_changed" });
	expect(f.resources[0]).toMatchObject({ starts: 0, stops: 1 });
	await f.owner.close();
});

test("T16 close overrides a pending bind and is idempotent", async () => {
	const f = fixture(),
		gate = Promise.withResolvers<void>();

	f.prepareWith(gate.promise);
	f.owner.bind(modern());
	await flush();
	const closed = f.owner.close();
	const repeated = f.owner.close();
	expect(() => f.owner.bind(legacy())).toThrow("Native connection closed");
	gate.resolve();
	await Promise.all([closed, repeated]);
	expect(f.owner.snapshot().phase).toBe("closed");
	expect(f.resources[0]).toMatchObject({ starts: 0, stops: 1 });
	f.owner.reset();
	f.owner.fail(new Error("late failure"));
	expect(f.owner.snapshot().phase).toBe("closed");
});

test("failed cleanup cannot publish a replacement or a closed state", async () => {
	const f = fixture();
	f.owner.bind(modern());
	await f.owner.settled();
	f.failClose();
	f.owner.bind(legacy());
	await f.owner.settled();
	expect(f.owner.snapshot()).toMatchObject({ phase: "draining", code: "delivery_cleanup_failed" });
	expect(() => f.owner.bind(modern("b"))).toThrow("Previous delivery resources");
	await expect(f.owner.close()).rejects.toMatchObject({ code: "delivery_cleanup_failed" });
	expect(f.preparing).toHaveLength(1);
});

test.each([7, 23, 123])(
	"T01/T03/T16 seeded session event sequences obey an independent ownership model (seed %s)",
	// Keep the independent model and its per-step assertions together.
	// oxlint-disable-next-line complexity/complexity
	async (seed) => {
		const f = fixture();

		let random = seed,
			expectedIdentity = "";

		let expected: ReturnType<typeof f.owner.snapshot>["phase"] = "unbound";

		for (let step = 0; step < 200; step++) {
			random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
			const event = random % 5;

			if (event < 3) {
				const target = event === 2 ? legacy() : modern(event === 0 ? "a" : "b");
				f.owner.bind(target);
				expected = target.legacy ? "legacy" : "active";
				expectedIdentity = target.identity;
			} else if (event === 3) {
				f.owner.reset();
				expected = "unbound";
			} else {
				f.owner.fail(new Error("failure"));
				expected = "failed";
			}

			await f.owner.settled();
			const state = f.owner.snapshot();
			expect(state.phase).toBe(expected);

			if (state.phase === "active" || state.phase === "legacy") expect(state.target.identity).toBe(expectedIdentity);
			expect(f.resources.filter((resource) => resource.starts === 1 && resource.stops === 0)).toHaveLength(
				expected === "active" ? 1 : 0,
			);

			for (const resource of f.resources) {
				expect(resource.starts).toBeLessThanOrEqual(1);
				expect(resource.stops).toBeLessThanOrEqual(1);
			}
		}

		await f.owner.close();
	},
);
