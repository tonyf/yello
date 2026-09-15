import { afterEach, expect, test } from "bun:test";
import { PassThrough, Writable } from "node:stream";
import { PiAdapter } from "./pi";

const adapters: PiAdapter[] = [];

afterEach(async () => {
	for (const adapter of adapters.splice(0)) await adapter.close();
});

function fixture(output: Writable = new PassThrough()) {
	const input = new PassThrough();
	const events: Array<{ type: string; content: string }> = [];
	const names: Array<string | undefined> = [];
	let stopped = false;
	output.on("data", (line) => events.push(JSON.parse(line.toString())));

	const adapter = new PiAdapter(
		"pi:one",
		() => {
			stopped = true;
		},
		input,
		output,
	);

	adapters.push(adapter);
	adapter.onNameChange((name) => names.push(name));
	adapter.attach();

	return { adapter, input, output, events, names, stopped: () => stopped };
}

const presentation = {
	kind: "notice" as const,
	content: "untrusted peer message",
	noticeId: "notice",
	contextKey: "pi:one",
};

test("pi admits delivery only after startup context, and receives native name events", async () => {
	const f = fixture();
	expect(await f.adapter.submit(presentation)).toMatchObject({ kind: "rejected" });
	f.input.write('{"type":"session_info","name":"Investigate queue ordering"}\n');
	expect(f.adapter.threadName).toBe("Investigate queue ordering");
	expect(f.names).toEqual(["Investigate queue ordering"]);
	await f.adapter.context("Yello identity: alice/test", "pending");
	expect(await f.adapter.submit(presentation)).toEqual({ kind: "success" });
	expect(f.events.map((event) => event.type)).toEqual(["context", "delivery"]);
});

test("pi rechecks authority and pipe lifetime immediately before delivery", async () => {
	const f = fixture();
	await f.adapter.context("identity", "ready");
	await expect(
		f.adapter.submit(presentation, {
			beforeWrite: async () => {
				throw new Error("assignment changed");
			},
		}),
	).rejects.toThrow("assignment changed");
	expect(f.events).toHaveLength(1);
	expect(await f.adapter.submit(presentation, { beforeWrite: () => f.adapter.close() })).toMatchObject({
		kind: "rejected",
	});
	expect(f.events).toHaveLength(1);
});

test("pi closes on EOF and reports uncertain delivery when the output pipe fails", async () => {
	let failWrite = false;

	const f = fixture(
		new Writable({
			write(_chunk, _encoding, callback) {
				callback(failWrite ? new Error("broken pipe") : undefined);
			},
		}),
	);

	await f.adapter.context("identity", "ready");
	failWrite = true;
	expect(await f.adapter.submit(presentation)).toEqual({ kind: "uncertain" });
	expect(f.stopped()).toBe(true);
	const eof = fixture();
	eof.input.end();
	await Bun.sleep(0);
	expect(eof.stopped()).toBe(true);
	expect(await eof.adapter.ready()).toBe(false);
});
