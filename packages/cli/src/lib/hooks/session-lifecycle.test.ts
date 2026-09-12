import { expect, test } from "bun:test";
import { CliError } from "@/lib/json-output";
import { SessionLifecycle } from "./session-lifecycle";

type Target = { identity: string };

type Resource = { id: number; target: Target; starts: number; stops: number };

const modern = (identity = "a"): Target => ({ identity });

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
		same: (a, b) => a.identity === b.identity,
		validate: () => {
			if (invalid) throw new CliError("Changed", "assignment_changed");
		},
		prepare: async (target) => {
			preparing.push(target);
			await preparation;

			if (failPrepare) throw new CliError("Try again", "initialization_failed");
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

test("T02/T03 stale preparation is disposed before replacement", async () => {
	const target = modern("b");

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
	expect(f.owner.snapshot().phase).toBe("active");
	expect(f.owner.diagnostics().staleCompletions).toBe(1);
	expect(f.resources.filter((resource) => resource.starts > 0)).toHaveLength(1);
	await f.owner.close();
});

test("T03 repeated replacement during one drain keeps the same drain and prepares once", async () => {
	const f = fixture(),
		drain = Promise.withResolvers<void>();

	f.owner.bind(modern());
	await f.owner.settled();
	f.closeWith(drain.promise);
	f.owner.bind(modern("b"));
	const epoch = f.owner.snapshot().epoch;
	f.owner.bind(modern("c"));
	f.owner.bind(modern("d"));
	expect(f.owner.snapshot().epoch).toBe(epoch);
	expect(f.resources[0]?.stops).toBe(1);
	drain.resolve();
	await f.owner.settled();
	expect(f.owner.snapshot()).toMatchObject({ phase: "active", target: modern("d") });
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
	expect(() => f.owner.bind(modern("b"))).toThrow("Native connection closed");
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
	f.owner.bind(modern("b"));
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
				const target = modern(event === 0 ? "a" : event === 1 ? "b" : "c");
				f.owner.bind(target);
				expected = "active";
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

			if (state.phase === "active") expect(state.target.identity).toBe(expectedIdentity);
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

function recovering(failure: CliError, delay = 1) {
	let calls = 0;
	let failures = 1;
	let valid = true;
	const started: string[] = [];

	const owner = new SessionLifecycle<Target, Target>(
		{
			same: (a, b) => a.identity === b.identity,
			validate: () => {
				if (!valid) throw new CliError("Selection changed", "assignment_changed");
			},
			prepare: async (target) => {
				calls++;

				if (failures-- > 0) throw failure;

				return target;
			},
			start: (target) => {
				started.push(target.identity);
			},
			stop: async () => {},
		},
		() => delay,
	);

	return {
		owner,
		started,
		calls: () => calls,
		invalidate: () => {
			valid = false;
		},
	};
}

test.each([
	new CliError("Timed out", "request_timeout"),
	new CliError("Unavailable", "http_503", 503),
	new CliError("Slow down", "http_429", 429),
])("transient initialization recovers without another bind: %s", async (failure) => {
	const f = recovering(failure);
	f.owner.bind(modern());
	await f.owner.settled();
	expect(f.calls()).toBe(2);
	expect(f.started).toEqual(["a"]);
	await f.owner.close();
});

test.each([
	new CliError("Unauthorized", "auth_expired", 401),
	new CliError("Changed", "assignment_changed"),
	new CliError("Uncertain", "delivery_outcome_unknown", 503),
	new CliError("Inspect ownership", "fence_installation_requires_inspection", 503),
])("permanent or uncertain failures never retry initialization: %s", async (failure) => {
	const f = recovering(failure);
	f.owner.bind(modern());
	await f.owner.settled();
	expect(f.calls()).toBe(1);
	expect(f.started).toEqual([]);
	expect(f.owner.snapshot()).toMatchObject({ phase: "failed", code: failure.code });
	await f.owner.close();
});

test("closing or replacing the identity cancels backoff immediately", async () => {
	for (const action of ["close", "replace"] as const) {
		const f = recovering(new CliError("Timed out", "request_timeout"), 60000);
		f.owner.bind(modern());
		await flush();
		expect(f.owner.snapshot()).toMatchObject({ phase: "retrying", attempt: 1, code: "request_timeout" });

		if (action === "close") await f.owner.close();
		else {
			f.owner.bind(modern("b"));
			await f.owner.settled();
			expect(f.started).toEqual(["b"]);
			await f.owner.close();
		}

		expect(f.started).not.toContain("a");
	}
});

test("selection is revalidated before a scheduled initialization retry", async () => {
	const f = recovering(new CliError("Timed out", "request_timeout"), 10);
	f.owner.bind(modern());
	await flush();
	expect(f.owner.snapshot().phase).toBe("retrying");
	f.invalidate();
	await f.owner.settled();
	expect(f.calls()).toBe(1);
	expect(f.owner.snapshot()).toMatchObject({ phase: "failed", code: "assignment_changed" });
	await f.owner.close();
});

test("initialization status honors the server Retry-After deadline", async () => {
	const f = recovering(new CliError("Slow down", "http_429", 429, undefined, undefined, 60));
	const started = Date.now();
	f.owner.bind(modern());
	await flush();
	const state = f.owner.snapshot();

	if (state.phase !== "retrying") throw new Error("Expected retry health");
	expect(state.retryAt).toBeGreaterThanOrEqual(started + 60000);
	await f.owner.close();
});
