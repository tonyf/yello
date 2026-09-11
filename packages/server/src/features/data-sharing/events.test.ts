import { afterEach, beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ redis: vi.fn(), send: vi.fn(), warn: vi.fn() }));

vi.mock("@server/infra/redis", () => ({ getRedisClient: mocks.redis }));

vi.mock("@server/infra/logger", () => ({ logger: { warn: mocks.warn }, serializeError: () => ({}) }));

beforeEach(() => vi.clearAllMocks());

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

test("streams await shared Redis readiness, survive canceled startup, and retain concurrent hints", async () => {
	vi.resetModules();
	vi.useFakeTimers();
	vi.stubEnv("NODE_ENV", "production");
	vi.stubEnv("REDIS_URL", "redis://localhost:6379");
	let establish!: () => void;
	let receive!: (value: string) => void;

	const subscribe = vi.fn((_channel: string, callback: (value: string) => void) => {
		receive = callback;

		return new Promise<void>((resolve) => {
			establish = resolve;
		});
	});

	vi.stubGlobal("Bun", {
		RedisClient: class {
			subscribe = subscribe;
			close = vi.fn();
		},
	});
	mocks.redis.mockReset().mockReturnValue({ send: mocks.send });
	mocks.send.mockReset().mockResolvedValue(1);
	const { dataSharingEvents } = await import("./stream");
	const { publishDataSharingInvalidation } = await import("./events");
	const hint = { chatId: crypto.randomUUID(), senderAgentId: crypto.randomUUID(), kind: "requests" as const };
	const canceled = new AbortController();
	const active = new AbortController();
	const first = dataSharingEvents(hint.chatId, [hint.senderAgentId], canceled.signal);
	const second = dataSharingEvents(hint.chatId, [hint.senderAgentId], active.signal);
	const firstReady = first.next();
	const observedReady = vi.fn();

	const secondReady = second.next().then((result) => {
		observedReady(result);

		return result;
	});

	await vi.advanceTimersByTimeAsync(0);
	expect(subscribe).toHaveBeenCalledOnce();
	// A local hint must not wake the startup wait before Redis is listening.
	publishDataSharingInvalidation(hint);
	await vi.advanceTimersByTimeAsync(1000);
	expect(observedReady).not.toHaveBeenCalled();
	canceled.abort();
	expect(await firstReady).toMatchObject({ done: true });
	establish();
	expect(await secondReady).toMatchObject({ value: { type: "ready" } });
	// Changes from another replica after the ready-triggered read are now observable.
	receive(JSON.stringify({ ...hint, kind: "grants" }));
	const changes = second.next();
	await vi.advanceTimersByTimeAsync(100);
	expect((await changes).value).toEqual({ type: "changes", changes: [hint, { ...hint, kind: "grants" }] });
	active.abort();
	await second.return();
	expect(vi.getTimerCount()).toBe(0);
});

test("failed subscription emits no ready event and the next stream retries establishment", async () => {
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
	const { dataSharingEvents } = await import("./stream");
	const lifetime = new AbortController();
	const chatId = crypto.randomUUID();
	const senderId = crypto.randomUUID();
	const first = dataSharingEvents(chatId, [senderId], lifetime.signal);
	await expect(first.next()).rejects.toThrow("subscription failed");
	expect(close).toHaveBeenCalledOnce();
	const next = dataSharingEvents(chatId, [senderId], lifetime.signal);
	expect(await next.next()).toMatchObject({ value: { type: "ready" } });
	expect(subscribe).toHaveBeenCalledTimes(2);
	lifetime.abort();
	await next.return();
});

test("local and remote delivery use minimal hints, reject malformed input, and tolerate Redis failures", async () => {
	vi.resetModules();
	vi.stubEnv("NODE_ENV", "production");
	vi.stubEnv("REDIS_URL", "redis://localhost:6379");
	let receive!: (value: string) => void;

	const subscribe = vi.fn(async (_channel: string, callback: (value: string) => void) => {
		receive = callback;
	});

	vi.stubGlobal("Bun", {
		RedisClient: class {
			subscribe = subscribe;
			close = vi.fn();
		},
	});
	mocks.redis.mockReturnValue({ send: mocks.send });
	mocks.send.mockResolvedValue(1);
	const { addDataSharingListener, publishDataSharingInvalidation } = await import("./events");
	const listener = vi.fn();
	const { remove, ready } = addDataSharingListener(listener);
	await ready;
	const hint = { chatId: crypto.randomUUID(), senderAgentId: crypto.randomUUID(), kind: "requests" as const };
	publishDataSharingInvalidation(hint);
	expect(listener).toHaveBeenCalledWith(hint);
	expect(subscribe.mock.calls[0][0]).toBe("data-sharing:v1:invalidations");
	expect(mocks.send).toHaveBeenCalledWith("PUBLISH", ["data-sharing:v1:invalidations", JSON.stringify(hint)]);
	listener.mockClear();
	receive(JSON.stringify({ ...hint, kind: "grants", value: "must never leave fanout" }));
	expect(listener).toHaveBeenCalledExactlyOnceWith({ ...hint, kind: "grants" });

	for (const invalid of [
		"bad json",
		"{}",
		JSON.stringify({ ...hint, kind: "secret" }),
		JSON.stringify({ ...hint, senderAgentId: "invalid" }),
	])
		receive(invalid);
	expect(listener).toHaveBeenCalledOnce();
	await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
	mocks.redis.mockImplementation(() => {
		throw new Error("unavailable");
	});
	expect(() => publishDataSharingInvalidation(hint)).not.toThrow();
	await vi.waitFor(() => expect(mocks.warn).toHaveBeenCalled());
	expect(listener).toHaveBeenCalledTimes(2);
	remove();
	receive(JSON.stringify(hint));
	expect(listener).toHaveBeenCalledTimes(2);
});

test("publication coalesces repeated hints while Redis is stalled and bounds the pending queue", async () => {
	vi.resetModules();
	vi.stubEnv("NODE_ENV", "test");
	mocks.redis.mockReset().mockReturnValue({ send: mocks.send });
	let release!: (value: number) => void;
	mocks.send
		.mockReset()
		.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					release = resolve;
				}),
		)
		.mockResolvedValue(1);
	const { publishDataSharingInvalidation } = await import("./events");
	const hint = { chatId: crypto.randomUUID(), senderAgentId: crypto.randomUUID(), kind: "policy" as const };

	for (let i = 0; i < 10_000; i++) publishDataSharingInvalidation(hint);
	expect(mocks.send).toHaveBeenCalledOnce();
	release(1);
	await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(2));
	mocks.send.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				release = resolve;
			}),
	);

	for (let i = 0; i < 2000; i++) publishDataSharingInvalidation({ ...hint, chatId: crypto.randomUUID() });
	expect(mocks.send).toHaveBeenCalledTimes(3);
	release(1);
	await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1003));
});
