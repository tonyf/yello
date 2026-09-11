import { afterEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ redis: vi.fn(), send: vi.fn(), warn: vi.fn() }));

vi.mock("@server/infra/redis", () => ({ getRedisClient: mocks.redis }));

vi.mock("@server/infra/logger", () => ({ logger: { warn: mocks.warn }, serializeError: () => ({}) }));

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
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
	const remove = addDataSharingListener(listener);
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
