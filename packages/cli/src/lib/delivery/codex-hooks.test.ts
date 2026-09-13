import { expect, test } from "bun:test";
import { AWAITING_HOOK_RETRY_SECONDS, CodexHookAdapter } from "./codex-hooks";
import { DeliveryFailure } from "./errors";
import type { NativePresentation } from "./offer";

function message(content: string): NativePresentation {
	return {
		kind: "message",
		chatId: crypto.randomUUID(),
		receiverId: "owner",
		batchId: "batch",
		receipt: "receipt",
		peerId: "peer",
		messages: [{ at: "t", content }],
		ack: "yello delivery ack",
		content,
	};
}

test("a submission outside a hook window is deferred for an hour without a native write", async () => {
	const adapter = new CodexHookAdapter();
	expect(await adapter.ready()).toBe(true);
	let authority = 0;

	const result = await adapter.submit(message("hello"), {
		beforeWrite: async () => {
			authority++;
		},
	});

	expect(result.kind).toBe("rejected");

	if (result.kind !== "rejected") throw new Error("expected rejection");
	expect(result.failure).toBeInstanceOf(DeliveryFailure);
	expect(result.failure).toMatchObject({
		code: "awaiting_hook",
		disposition: "retry",
		retryAfterSeconds: AWAITING_HOOK_RETRY_SECONDS,
	});
	// No write happened, so authority was never revalidated.
	expect(authority).toBe(0);
});

test("a drain notifies readiness listeners, collects every submission, and closes its window", async () => {
	const adapter = new CodexHookAdapter();
	let changes = 0;
	adapter.onReadinessChange(() => {
		changes++;
	});
	const draining = adapter.drain({ quietMs: 200, maxMs: 2000 });
	expect(adapter.draining).toBe(true);
	expect(changes).toBe(1);
	const first = await adapter.submit(message("one"), { beforeWrite: async () => {} });
	await Bun.sleep(50);
	const second = await adapter.submit(message("two"));
	expect([first.kind, second.kind]).toEqual(["success", "success"]);
	expect(await draining).toEqual(["one", "two"]);
	expect(adapter.draining).toBe(false);
	// The window is closed again, so a late submission waits for the next hook.
	expect((await adapter.submit(message("three"))).kind).toBe("rejected");
});

test("a drain with nothing to present returns after the quiet window and honors its cap", async () => {
	const adapter = new CodexHookAdapter();
	const started = performance.now();
	expect(await adapter.drain({ quietMs: 100, maxMs: 1000 })).toEqual([]);
	const quiet = performance.now() - started;
	expect(quiet).toBeGreaterThanOrEqual(90);
	expect(quiet).toBeLessThan(900);

	// Continuous submissions cannot extend the window past its cap.
	const capped = adapter.drain({ quietMs: 200, maxMs: 300 });

	const feeder = (async () => {
		for (let i = 0; i < 20; i++) {
			await adapter.submit(message(String(i)));
			await Bun.sleep(40);
		}
	})();

	const collected = await capped;
	await feeder;
	expect(collected.length).toBeGreaterThan(3);
	expect(collected.length).toBeLessThan(20);
});

test("only one hook drains at a time and a closed adapter refuses both drains and submissions", async () => {
	const adapter = new CodexHookAdapter();
	const draining = adapter.drain({ quietMs: 50, maxMs: 200 });
	await expect(adapter.drain()).rejects.toMatchObject({ code: "hook_drain_in_progress" });
	await draining;
	await adapter.close();
	expect(await adapter.ready()).toBe(false);
	await expect(adapter.drain()).rejects.toMatchObject({ code: "codex_unavailable" });
	const result = await adapter.submit(message("late"));
	expect(result).toMatchObject({ kind: "rejected", failure: { code: "codex_unavailable", disposition: "stop" } });
});

test("an aborted drain returns what it collected so far", async () => {
	const adapter = new CodexHookAdapter();
	const controller = new AbortController();
	const draining = adapter.drain({ signal: controller.signal, quietMs: 5000, maxMs: 10000 });
	await adapter.submit(message("partial"));
	controller.abort();
	expect(await draining).toEqual(["partial"]);
	expect(adapter.draining).toBe(false);
});
