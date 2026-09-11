import { logger } from "@server/infra/logger";
import { afterEach, expect, test, vi } from "vitest";
import { publishDiscoveryInvalidation } from "./fanout";
import { discoveryEvents } from "./stream";

const lifetimes: AbortController[] = [];

function fixture(authorized: (ids: string[]) => Promise<Set<string>> = async (ids) => new Set(ids)) {
	vi.useFakeTimers();
	const lifetime = new AbortController();
	lifetimes.push(lifetime);
	const profileId = crypto.randomUUID();
	const source = discoveryEvents(profileId, authorized, lifetime.signal);
	const events: { type: string; chatId?: string }[] = [];

	const reading = (async () => {
		for await (const event of source) events.push(event);
	})();

	return {
		events,
		reading,
		lifetime,
		publish: (chatId: string) => publishDiscoveryInvalidation({ profileId, chatId }),
	};
}

afterEach(() => {
	for (const lifetime of lifetimes.splice(0)) lifetime.abort();
	vi.useRealTimers();
});

test.each([20, 200])("a fast reader receives %i authorized hints without resync", async (count) => {
	const denied = crypto.randomUUID();
	const authorize = vi.fn(async (ids: string[]) => new Set(ids.filter((id) => id !== denied)));
	const f = fixture(authorize);
	const ids = Array.from({ length: count }, () => crypto.randomUUID());

	for (const id of [...ids, ...ids]) f.publish(id);

	if (count < 200) f.publish(denied);
	await vi.advanceTimersByTimeAsync(200);
	expect(authorize).toHaveBeenCalledTimes(1);
	expect(f.events).toEqual([{ type: "ready" }, ...ids.map((chatId) => ({ type: "chat_activity", chatId }))]);
	f.lifetime.abort();
	await f.reading;
});

test("closing during authorization discards the late batch", async () => {
	const gate = Promise.withResolvers<Set<string>>();
	const authorize = vi.fn(() => gate.promise);
	const f = fixture(authorize);
	const id = crypto.randomUUID();
	f.publish(id);
	await vi.advanceTimersByTimeAsync(100);
	expect(authorize).toHaveBeenCalledTimes(1);
	f.lifetime.abort();
	gate.resolve(new Set([id]));
	await vi.advanceTimersByTimeAsync(100);
	await f.reading;
	expect(f.events).toEqual([{ type: "ready" }]);
});

test("a stalled consumer retains subsequent hints without timers or authorization work", async () => {
	vi.useFakeTimers();
	const lifetime = new AbortController();
	lifetimes.push(lifetime);
	const profileId = crypto.randomUUID();
	const authorize = vi.fn(async (ids: string[]) => new Set(ids));
	const source = discoveryEvents(profileId, authorize, lifetime.signal);
	await source.next();
	const batches = [crypto.randomUUID(), crypto.randomUUID()];
	publishDiscoveryInvalidation({ profileId, chatId: batches[0] });
	const first = source.next();
	await vi.advanceTimersByTimeAsync(100);
	publishDiscoveryInvalidation({ profileId, chatId: batches[1] });
	await vi.advanceTimersByTimeAsync(300);
	expect(authorize).toHaveBeenCalledTimes(1);
	expect(vi.getTimerCount()).toBe(0);
	const second = source.next();
	await vi.advanceTimersByTimeAsync(100);
	expect((await first).value).toEqual({ type: "chat_activity", chatId: batches[0] });
	expect((await second).value).toEqual({ type: "chat_activity", chatId: batches[1] });
	expect(authorize).toHaveBeenCalledTimes(2);
	await source.return(undefined);
});

test("authorization failure is logged, requests resync, and allows the next batch", async () => {
	const error = new Error("discovery authorization unavailable");
	const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
	const authorize = vi.fn(async (ids: string[]) => new Set(ids)).mockRejectedValueOnce(error);
	const f = fixture(authorize);

	try {
		f.publish(crypto.randomUUID());
		await vi.advanceTimersByTimeAsync(100);
		expect(f.events).toEqual([{ type: "ready" }, { type: "resync" }]);
		expect(warn).toHaveBeenCalledExactlyOnceWith(
			"chat discovery authorization failed",
			expect.objectContaining({ error: error.message }),
		);
		const next = crypto.randomUUID();
		f.publish(next);
		await vi.advanceTimersByTimeAsync(100);
		expect(f.events.at(-1)).toEqual({ type: "chat_activity", chatId: next });
		expect(authorize).toHaveBeenCalledTimes(2);
	} finally {
		f.lifetime.abort();
		await f.reading;
		warn.mockRestore();
	}
});

test("abort releases the consumer before a pending authorization settles", async () => {
	const gate = Promise.withResolvers<Set<string>>();
	const authorize = vi.fn(() => gate.promise);
	const f = fixture(authorize);
	f.publish(crypto.randomUUID());
	await vi.advanceTimersByTimeAsync(100);
	expect(authorize).toHaveBeenCalledTimes(1);
	f.lifetime.abort();
	await f.reading;
	expect(vi.getTimerCount()).toBe(0);
	gate.reject(new Error("late authorization failure"));
	await vi.advanceTimersByTimeAsync(0);
	expect(f.events).toEqual([{ type: "ready" }]);
});

test("overflow while a consumer is blocked coalesces to one resync", async () => {
	vi.useFakeTimers();
	const lifetime = new AbortController();
	lifetimes.push(lifetime);
	const profileId = crypto.randomUUID();
	const authorize = vi.fn(async (ids: string[]) => new Set(ids));
	const source = discoveryEvents(profileId, authorize, lifetime.signal);
	await source.next();

	for (let i = 0; i < 10_000; i++) publishDiscoveryInvalidation({ profileId, chatId: crypto.randomUUID() });
	expect(vi.getTimerCount()).toBe(0);
	expect(authorize).not.toHaveBeenCalled();
	const next = source.next();
	await vi.advanceTimersByTimeAsync(100);
	expect((await next).value).toEqual({ type: "resync" });
	expect(authorize).not.toHaveBeenCalled();
	const recovered = crypto.randomUUID();
	publishDiscoveryInvalidation({ profileId, chatId: recovered });
	const recoveredEvent = source.next();
	await vi.advanceTimersByTimeAsync(100);
	expect((await recoveredEvent).value).toEqual({ type: "chat_activity", chatId: recovered });
	expect(authorize).toHaveBeenCalledExactlyOnceWith([recovered]);
	await source.return(undefined);
});
