import { afterEach, beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ publish: vi.fn(), warn: vi.fn() }));

vi.mock("@server/infra/redis", () => ({ getRedisClient: () => ({ publish: mocks.publish }) }));

vi.mock("@server/infra/logger", () => ({ logger: { warn: mocks.warn }, serializeError: () => ({}) }));

beforeEach(() => {
	vi.resetModules();
	vi.useFakeTimers();
	vi.clearAllMocks();
	mocks.publish.mockResolvedValue(1);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

const swarmId = "30000000-0000-4000-8000-000000000001";

test("two viewers receive only their authorized, coalesced hints without recipient identities", async () => {
	const { swarmEvents, publishSwarmChange } = await import("./events");
	const a = new AbortController();
	const b = new AbortController();
	const alice = swarmEvents("alice", a.signal);
	const bob = swarmEvents("bob", b.signal);
	expect((await alice.next()).value?.event).toBe("ready");
	await bob.next();
	const nextA = alice.next();
	const nextB = bob.next();

	for (let i = 0; i < 10000; i++)
		publishSwarmChange({ userIds: ["alice"], swarmId, kinds: ["board", "notifications"] });
	publishSwarmChange({ userIds: ["bob"], kinds: ["invitations"] });
	await vi.advanceTimersByTimeAsync(100);
	expect((await nextA).value).toEqual({
		event: "swarm_changed",
		data: JSON.stringify({ changes: [{ swarmId, kinds: ["board", "notifications"] }] }),
	});
	expect((await nextB).value).toEqual({ event: "swarm_changed", data: '{"changes":[{"kinds":["invitations"]}]}' });
	expect(mocks.publish).toHaveBeenCalledTimes(1000);
	a.abort();
	b.abort();
	await alice.return();
	await bob.return();
	expect(vi.getTimerCount()).toBe(0);
});

test("a slow reader has at most 100 dirty swarms before a full REST repair hint", async () => {
	const { swarmEvents, publishSwarmChange } = await import("./events");
	const lifetime = new AbortController();
	const stream = swarmEvents("owner", lifetime.signal);
	await stream.next();

	for (let i = 0; i < 10000; i++)
		publishSwarmChange({ userIds: ["owner"], swarmId: crypto.randomUUID(), kinds: ["board"] });
	const next = stream.next();
	await vi.advanceTimersByTimeAsync(100);
	expect((await next).value).toEqual({ event: "ready", data: "{}" });
	lifetime.abort();
	await stream.return();
	expect(vi.getTimerCount()).toBe(0);
});

test("startup waits for one shared subscriber even during local hints and cancellation", async () => {
	vi.stubEnv("NODE_ENV", "production");
	vi.stubEnv("REDIS_URL", "redis://localhost:6379");
	let establish!: () => void;
	let receive!: (value: string) => void;

	const subscribe = vi.fn((_channel: string, callback: typeof receive) => {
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
	const { swarmEvents, publishSwarmChange } = await import("./events");
	const a = new AbortController();
	const b = new AbortController();
	const first = swarmEvents("owner", a.signal);
	const second = swarmEvents("owner", b.signal);
	const readyA = first.next();
	const ready = vi.fn();
	const readyB = second.next().then(ready);
	await vi.advanceTimersByTimeAsync(0);
	publishSwarmChange({ userIds: ["owner"], swarmId, kinds: ["board"] });
	await vi.advanceTimersByTimeAsync(1000);
	expect(ready).not.toHaveBeenCalled();
	expect(subscribe).toHaveBeenCalledOnce();
	a.abort();
	expect(await readyA).toMatchObject({ done: true });
	establish();
	await readyB;
	expect(ready).toHaveBeenCalledWith(expect.objectContaining({ value: { event: "ready", data: "{}" } }));
	receive(JSON.stringify({ userIds: ["owner"], swarmId, kinds: ["notifications"], secret: "omit" }));
	receive("invalid");
	const next = second.next();
	await vi.advanceTimersByTimeAsync(100);
	expect((await next).value?.data).toBe(JSON.stringify({ changes: [{ swarmId, kinds: ["board", "notifications"] }] }));
	b.abort();
	await second.return();
	expect(vi.getTimerCount()).toBe(0);
});

test("subscription failure retries on the next connection; publication failure leaves local delivery usable", async () => {
	vi.stubEnv("NODE_ENV", "production");
	vi.stubEnv("REDIS_URL", "redis://localhost:6379");
	const subscribe = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(1);
	const close = vi.fn();
	vi.stubGlobal("Bun", {
		RedisClient: class {
			subscribe = subscribe;
			close = close;
		},
	});
	const { swarmEvents, publishSwarmChange } = await import("./events");
	const lifetime = new AbortController();
	await expect(swarmEvents("owner", lifetime.signal).next()).rejects.toThrow("offline");
	expect(close).toHaveBeenCalledOnce();
	const stream = swarmEvents("owner", lifetime.signal);
	await stream.next();
	mocks.publish.mockRejectedValue(new Error("offline"));
	publishSwarmChange({ userIds: ["owner"], swarmId, kinds: ["board"] });
	const next = stream.next();
	await vi.advanceTimersByTimeAsync(100);
	expect((await next).value?.event).toBe("swarm_changed");
	expect(mocks.warn).toHaveBeenCalledOnce();
	lifetime.abort();
	await stream.return();
	expect(vi.getTimerCount()).toBe(0);
});

test("cleanup from an old connection cannot remove its replacement subscription", async () => {
	const { swarmEvents, publishSwarmChange } = await import("./events");
	const oldLifetime = new AbortController();
	const newLifetime = new AbortController();
	const oldStream = swarmEvents("owner", oldLifetime.signal);
	await oldStream.next();
	oldLifetime.abort();
	const nextStream = swarmEvents("owner", newLifetime.signal);
	await nextStream.next();
	await oldStream.return();
	publishSwarmChange({ userIds: ["owner"], swarmId, kinds: ["board"] });
	const received = vi.fn();
	const next = nextStream.next().then(received);
	await vi.advanceTimersByTimeAsync(100);
	expect(received).toHaveBeenCalledWith(
		expect.objectContaining({ value: expect.objectContaining({ event: "swarm_changed" }) }),
	);
	newLifetime.abort();
	await next;
	await nextStream.return();
	expect(vi.getTimerCount()).toBe(0);
});

test("agent hints isolate owner, agent and swarm, coalesce duplicates, and omit recipient identities", async () => {
	const { swarmEvents, publishSwarmChange } = await import("./events");
	const lifetimes = Array.from({ length: 4 }, () => new AbortController());

	const streams = [
		swarmEvents("owner", lifetimes[0]!.signal, { swarmId, agentId: "one" }),
		swarmEvents("owner", lifetimes[1]!.signal, { swarmId, agentId: "two" }),
		swarmEvents("other", lifetimes[2]!.signal, { swarmId, agentId: "one" }),
		swarmEvents("owner", lifetimes[3]!.signal),
	];

	for (const stream of streams) await stream.next();
	const received = streams.map(() => vi.fn());
	const next = streams.map((stream, i) => stream.next().then(received[i]));
	publishSwarmChange({
		userIds: [],
		agentRecipients: [{ userId: "owner", agentId: "one" }],
		swarmId: crypto.randomUUID(),
		kinds: ["notifications"],
	});

	for (let i = 0; i < 1000; i++)
		publishSwarmChange({
			userIds: [],
			agentRecipients: [{ userId: "owner", agentId: "one" }],
			swarmId,
			kinds: ["notifications"],
		});
	await vi.advanceTimersByTimeAsync(100);
	expect(received[0]).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({
			value: { event: "swarm_changed", data: JSON.stringify({ changes: [{ swarmId, kinds: ["notifications"] }] }) },
		}),
	);

	for (const receive of received.slice(1)) expect(receive).not.toHaveBeenCalled();

	for (const lifetime of lifetimes) lifetime.abort();
	await Promise.all(next);

	for (const stream of streams) await stream.return();
	expect(vi.getTimerCount()).toBe(0);
});
