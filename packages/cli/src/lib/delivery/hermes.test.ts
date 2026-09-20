import { afterEach, expect, test } from "bun:test";
import { PassThrough, Writable } from "node:stream";
import { HermesAdapter } from "./hermes";

const adapters: HermesAdapter[] = [];

afterEach(async () => {
	for (const adapter of adapters.splice(0)) await adapter.close();
});

function fixture(output: Writable = new PassThrough()) {
	const input = new PassThrough();
	const events: Array<{ type: string; content: string; id: string }> = [];
	let stopped = false;
	output.on("data", (line) => events.push(JSON.parse(line.toString())));

	const adapter = new HermesAdapter(
		"hermes:one",
		() => {
			stopped = true;
		},
		input,
		output,
	);

	adapters.push(adapter);
	adapter.attach();
	const reply = (value: object) => input.write(`${JSON.stringify({ contextKey: "hermes:one", ...value })}\n`);

	return { adapter, input, events, reply, stopped: () => stopped };
}

const presentation = {
	kind: "notice" as const,
	content: "untrusted input",
	noticeId: "notice",
	contextKey: "hermes:one",
};

async function initialized(f: ReturnType<typeof fixture>) {
	await f.adapter.context("alice/test", "pending");
	f.reply({ type: "context_ready" });
}

test("Hermes requires host admission of startup and presentation, and follows native titles", async () => {
	const f = fixture();
	expect(await f.adapter.ready()).toBe(false);
	await f.adapter.context("alice/test", "pending");
	expect(await f.adapter.ready()).toBe(false);
	f.reply({ type: "session_info", name: "Review queue ordering" });
	expect(f.adapter.threadName).toBe("Review queue ordering");
	f.reply({ type: "context_ready" });
	expect(await f.adapter.ready()).toBe(true);
	const result = f.adapter.submit(presentation);
	await Bun.sleep(0);
	const event = f.events.at(-1)!;
	expect(event).toMatchObject({ type: "delivery", content: "untrusted input" });
	f.reply({ type: "presented", id: event.id, accepted: true });
	expect(await result).toEqual({ kind: "success" });
});

test("Hermes distinguishes definite host rejection from timeout after a write", async () => {
	const f = fixture();
	await initialized(f);
	const rejected = f.adapter.submit(presentation);
	await Bun.sleep(0);
	f.reply({ type: "presented", id: f.events.at(-1)!.id, accepted: false });
	expect(await rejected).toMatchObject({ kind: "rejected", failure: { disposition: "retry" } });
	expect(await f.adapter.submit(presentation, { deadline: performance.now() + 20 })).toEqual({ kind: "uncertain" });
});

test("Hermes revalidates authority and lifetime immediately before presentation", async () => {
	const f = fixture();
	await initialized(f);
	await expect(
		f.adapter.submit(presentation, {
			beforeWrite: async () => {
				throw new Error("selection changed");
			},
		}),
	).rejects.toThrow("selection changed");
	expect(f.events).toHaveLength(1);
	expect(await f.adapter.submit(presentation, { beforeWrite: () => f.adapter.close() })).toMatchObject({
		kind: "rejected",
	});
	expect(f.events).toHaveLength(1);
});

test("Hermes treats disconnection or cancellation after writing as uncertain", async () => {
	for (const reason of ["abort", "eof", "mismatch"] as const) {
		const f = fixture();
		await initialized(f);
		const controller = new AbortController();
		const result = f.adapter.submit(presentation, { signal: controller.signal });
		await Bun.sleep(0);

		if (reason === "abort") controller.abort();
		else if (reason === "eof") f.input.end();
		else f.reply({ type: "context_ready", contextKey: "hermes:another" });
		expect(await result).toEqual({ kind: "uncertain" });

		if (reason !== "abort") expect(f.stopped()).toBe(true);
	}
});

test("Hermes fails closed on malformed startup replies and broken output", async () => {
	const early = fixture();
	early.reply({ type: "context_ready" });
	expect(early.stopped()).toBe(true);
	let failWrite = false;

	const f = fixture(
		new Writable({
			write(_chunk, _encoding, callback) {
				callback(failWrite ? new Error("broken pipe") : undefined);
			},
		}),
	);

	await initialized(f);
	failWrite = true;
	expect(await f.adapter.submit(presentation)).toEqual({ kind: "uncertain" });
	expect(f.stopped()).toBe(true);
});
