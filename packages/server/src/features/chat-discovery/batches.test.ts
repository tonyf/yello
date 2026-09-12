import { afterEach, expect, test, vi } from "vitest";

vi.mock("@server/infra/redis", () => ({ getRedisClient: () => null }));

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

test("viewer streams share Redis readiness, cancel pending startup, and retain concurrent local and remote hints", async () => {
	vi.resetModules();
	vi.useFakeTimers();
	vi.stubEnv("NODE_ENV", "production");
	vi.stubEnv("REDIS_URL", "redis://localhost:6379");
	const gate = Promise.withResolvers<void>();
	let receive!: (value: string) => void;

	const subscribe = vi.fn((_channel: string, callback: (value: string) => void) => {
		receive = callback;

		return gate.promise;
	});

	vi.stubGlobal("Bun", {
		RedisClient: class {
			subscribe = subscribe;
			close = vi.fn();
		},
	});
	const { discoveryBatches } = await import("./batches");
	const { publishDiscoveryInvalidation } = await import("./fanout");
	const hint = { profileId: crypto.randomUUID(), chatId: crypto.randomUUID() };

	const canceled = new AbortController(),
		active = new AbortController();

	const first = discoveryBatches((event) => event.profileId === hint.profileId, canceled.signal);
	const second = discoveryBatches((event) => event.profileId === hint.profileId, active.signal);
	const firstReady = first.next();
	const observedReady = vi.fn();

	const secondReady = second.next().then((result) => {
		observedReady(result);

		return result;
	});

	await vi.advanceTimersByTimeAsync(0);
	expect(subscribe).toHaveBeenCalledOnce();
	publishDiscoveryInvalidation(hint);
	await vi.advanceTimersByTimeAsync(1000);
	expect(observedReady).not.toHaveBeenCalled();
	canceled.abort();
	expect(await firstReady).toMatchObject({ done: true });
	gate.resolve();
	expect(await secondReady).toMatchObject({ value: { type: "ready" } });
	const remote = { ...hint, chatId: crypto.randomUUID() };
	receive(JSON.stringify(remote));
	const changes = second.next();
	await vi.advanceTimersByTimeAsync(100);
	expect((await changes).value).toEqual({ type: "changes", changes: [hint, remote], resync: false });
	active.abort();
	await second.return();
	expect(vi.getTimerCount()).toBe(0);
});

test("failed subscription emits no ready and the next viewer retries establishment", async () => {
	vi.resetModules();
	vi.stubEnv("NODE_ENV", "production");
	vi.stubEnv("REDIS_URL", "redis://localhost:6379");
	const subscribe = vi.fn().mockRejectedValueOnce(new Error("subscription failed")).mockResolvedValue(undefined);
	const close = vi.fn();
	vi.stubGlobal("Bun", {
		RedisClient: class {
			subscribe = subscribe;
			close = close;
		},
	});
	const { discoveryBatches } = await import("./batches");
	const lifetime = new AbortController();
	const profiles = new Set<string>([crypto.randomUUID()]);
	await expect(discoveryBatches((event) => profiles.has(event.profileId), lifetime.signal).next()).rejects.toThrow(
		"subscription failed",
	);
	expect(close).toHaveBeenCalledOnce();
	const next = discoveryBatches((event) => profiles.has(event.profileId), lifetime.signal);
	expect(await next.next()).toMatchObject({ value: { type: "ready" } });
	expect(subscribe).toHaveBeenCalledTimes(2);
	lifetime.abort();
	await next.return();
});
