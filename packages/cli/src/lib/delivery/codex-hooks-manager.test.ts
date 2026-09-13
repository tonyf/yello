import { expect, test } from "bun:test";
import { CodexHookAdapter } from "./codex-hooks";
import { sessionFixture } from "./fixtures/session-fixture";

async function until(predicate: () => boolean, timeout = 3500) {
	const deadline = Date.now() + timeout;

	while (!predicate()) {
		if (Date.now() >= deadline) throw new Error("Condition timed out");
		await Bun.sleep(10);
	}
}

function receipt(content: string) {
	const match = /--batch (\S+) --receipt (\S+)/.exec(content);

	if (!match?.[1] || !match[2]) throw new Error("No receipt in presentation");

	return { batch: match[1], handle: match[2] };
}

test("hook delivery defers a sealed batch without polling, presents it during a drain, and takes the ACK", async () => {
	const adapter = new CodexHookAdapter();
	const f = sessionFixture({ adapter });
	const chat = f.add("hello from the peer");
	await f.start();
	await f.clock.advance(2000);
	const status = () => f.manager.status(chat.id).chats[0];
	// The batch sealed, one presentation attempt was refused, and the chat now waits for a hook.
	expect(status()?.pending?.messages).toBe(1);
	expect(status()?.state).toBe("awaiting_hook");
	expect(f.writes).toHaveLength(0);
	const checksBefore = f.checks.length;
	await f.clock.advance(600000);
	// Ten minutes without a hook produce no further writer checks.
	expect(f.checks.length).toBe(checksBefore);
	expect(f.manager.hasDuePresentation()).toBe(false);

	f.manager.nativeChanged();
	expect(f.manager.hasDuePresentation()).toBe(true);
	const draining = adapter.drain({ quietMs: 300, maxMs: 3000 });
	await until(() => adapter.draining === false);
	const presentations = await draining;
	expect(presentations).toHaveLength(1);
	expect(presentations[0]).toContain("hello from the peer");
	expect(status()?.state).toBe("waiting_for_ack");
	// The drain itself revalidates the writer; it never resumes background polling.
	expect(f.checks.length).toBeLessThanOrEqual(checksBefore + 2);

	const { batch, handle } = receipt(presentations[0] ?? "");
	await f.manager.ack(chat.id, batch, handle, "got it");
	expect(f.writes).toHaveLength(1);
	expect(f.writes[0]?.input.receipt?.batchId).toBe(batch);
	expect(status()?.state).toBe("ready");
	expect(f.fatal).toEqual([]);

	// Nothing is due after the ACK, so the next hook drains nothing.
	f.manager.nativeChanged();
	expect(f.manager.hasDuePresentation()).toBe(false);
	await f.manager.close();
});
