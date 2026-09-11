import { afterEach, expect, test, vi } from "vitest";
import { publishDiscoveryInvalidation } from "./fanout";
import { DiscoveryStream } from "./stream";

const lifetimes: AbortController[] = [];

function fixture(authorized: (ids: string[]) => Promise<Set<string>> = async (ids) => new Set(ids)) {
	vi.useFakeTimers();
	const lifetime = new AbortController();
	lifetimes.push(lifetime);
	const profileId = crypto.randomUUID();
	const reader = new DiscoveryStream(profileId, authorized).open(lifetime.signal).getReader();
	const events: { type: string; chatId?: string }[] = [];

	const reading = (async () => {
		for (;;) {
			const { value, done } = await reader.read();

			if (done) return;

			for (const line of new TextDecoder().decode(value).split("\n"))
				if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)));
		}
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

test("a stalled reader retains subsequent hints until a chunk can be consumed", async () => {
	vi.useFakeTimers();
	const lifetime = new AbortController();
	lifetimes.push(lifetime);
	const profileId = crypto.randomUUID();
	const authorize = vi.fn(async (ids: string[]) => new Set(ids));
	const reader = new DiscoveryStream(profileId, authorize).open(lifetime.signal).getReader();
	await reader.read();
	const batches = [crypto.randomUUID(), crypto.randomUUID()];
	publishDiscoveryInvalidation({ profileId, chatId: batches[0] });
	await vi.advanceTimersByTimeAsync(100);
	publishDiscoveryInvalidation({ profileId, chatId: batches[1] });
	await vi.advanceTimersByTimeAsync(300);
	expect(authorize).toHaveBeenCalledTimes(1);
	const first = new TextDecoder().decode((await reader.read()).value);
	await vi.advanceTimersByTimeAsync(100);
	const second = new TextDecoder().decode((await reader.read()).value);
	expect(first).toContain(batches[0]);
	expect(second).toContain(batches[1]);
	expect(first + second).not.toContain("resync");
	expect(authorize).toHaveBeenCalledTimes(2);
	await reader.cancel();
});
