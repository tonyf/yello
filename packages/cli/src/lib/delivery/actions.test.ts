import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { createNativeFixture } from "../../../e2e/native-fixture";
import { codexContext } from "../session-context";
import { SessionStore } from "../session-store";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
});
function gate() {
	const entered = Promise.withResolvers<void>();
	const released = Promise.withResolvers<void>();
	cleanup.push(() => released.resolve());
	return {
		entered: entered.promise,
		release: () => released.resolve(),
		wait: async () => {
			entered.resolve();
			await released.promise;
		},
	};
}
async function fixture(options: Parameters<typeof createNativeFixture>[1]) {
	const root = mkdtempSync("/tmp/yello-reply-action-");
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const f = await createNativeFixture(root, options);
	cleanup.push(f.close);
	const sessions = new SessionStore(f.store);
	const selection = {
		context: codexContext("reply-task"),
		serverUrl: f.serverUrl,
		identityId: f.profiles[0].id,
		runtimeId: f.profiles[0].agentAuthId,
		handle: f.profiles[0].handle,
		endpoint: { harness: "codex" as const, threadId: "reply-task", socketPath: join(root, "absent.sock") },
	};
	const assignment = sessions.select(selection);
	if (!assignment.receiverId) throw new Error("Expected receiver");
	const id = assignment.receiverId;
	f.chats[0].messages.push({ id: "incoming", content: "Trigger" });
	const source = { chatId: f.chats[0].chatId, generation: f.chats[0].generation };
	f.store.streamSource(id, { ...source, position: "0" });
	f.store.enqueue(
		id,
		[
			{
				source,
				start: "0",
				end: "1",
				tail: "1",
				messages: [
					{
						position: "0",
						messageId: "incoming",
						fromAgentId: f.profiles[1].id,
						toAgentId: f.profiles[0].id,
						createdAt: source.generation,
					},
				],
			},
		],
		Date.now(),
	);
	const pending = f.store.pending(id);
	if (!pending) throw new Error("Expected batch");
	f.store.transition(id, pending.id, "submitting");
	const startReply = (content = "Reply") => {
		const child = Bun.spawn(
			[
				process.execPath,
				resolve(import.meta.dir, "../../index.ts"),
				"delivery",
				"reply",
				"--receiver",
				id,
				"--batch",
				pending.id,
				"--revision",
				assignment.revision,
				"--message",
				content,
			],
			{
				cwd: root,
				stdout: "pipe",
				stderr: "pipe",
				env: {
					...process.env,
					AI_AGENT: "test",
					YELLO_CONFIG_DIR: root,
					YELLO_SERVER_URL: f.serverUrl,
					YELLO_SENTRY_DSN: "",
					CODEX_THREAD_ID: "reply-task",
					CLAUDE_CODE_SESSION_ID: "",
					YELLO_AGENT_SESSION: "",
					YELLO_NATIVE_CONTEXT: "",
				},
			},
		);
		cleanup.push(async () => {
			child.kill();
			await child.exited;
		});
		return {
			child,
			result: Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]),
		};
	};
	return { ...f, id, pending, startReply, sessions, selection };
}

test("a reply whose batch is acknowledged during authorization does not send", async () => {
	const check = gate();
	const f = await fixture({ beforeDeliverySources: check.wait });
	const reply = f.startReply();
	await check.entered;
	f.store.acknowledge(f.id, f.pending.id);
	check.release();
	const [code] = await reply.result;
	expect(code).not.toBe(0);
	expect(f.requests.filter((request) => request.method === "POST" && request.path.endsWith("/messages"))).toEqual([]);
});

test("an in-flight reply blocks acknowledgement, resolution, and identity switching", async () => {
	const send = gate();
	const f = await fixture({ beforeReply: send.wait });
	const reply = f.startReply();
	await send.entered;
	try {
		expect(() => f.store.acknowledge(f.id, f.pending.id)).toThrow("reply is still in progress");
		expect(() =>
			f.sessions.select({ ...f.selection, identityId: "other", runtimeId: "other", preference: "manual" }),
		).toThrow("reply is still in progress");
		f.store.disable(f.id);
		expect(() => f.store.resolve(f.id, f.pending.id, "retry")).toThrow("reply is still in progress");
	} finally {
		send.release();
	}
	const [code, , stderr] = await reply.result;
	expect(code, stderr).toBe(0);
	expect(f.store.acknowledge(f.id, f.pending.id)).toBe(true);
});

test("a crashed reply process releases its reservation without advancing the batch", async () => {
	const send = gate();
	const f = await fixture({ beforeReply: send.wait });
	const reply = f.startReply();
	await send.entered;
	reply.child.kill("SIGKILL");
	await reply.child.exited;
	send.release();
	expect(f.store.pending(f.id)?.id).toBe(f.pending.id);
	expect(f.store.acknowledge(f.id, f.pending.id)).toBe(true);
});

test("a reply retried after losing the accepted response reuses its key across processes", async () => {
	const accepted = gate();
	const keys: string[] = [];
	const f = await fixture({
		beforeReply: async ({ clientMessageId }) => {
			keys.push(clientMessageId);
			if (keys.length === 1) await accepted.wait();
		},
	});
	const first = f.startReply();
	await accepted.entered;
	first.child.kill("SIGKILL");
	await first.child.exited;
	accepted.release();
	const [code, , stderr] = await f.startReply().result;
	expect(code, stderr).toBe(0);
	expect(keys).toHaveLength(2);
	expect(keys[1]).toBe(keys[0]);
	const [otherCode] = await f.startReply("Another reply").result;
	expect(otherCode).toBe(0);
	expect(keys[2]).not.toBe(keys[0]);
	expect(f.store.pending(f.id)?.id).toBe(f.pending.id);
});

for (const change of ["generation", "message"] as const) {
	test(`reply rejects a changed ${change} before sending`, async () => {
		const f = await fixture({});
		if (change === "generation") f.chats[0].generation = "2026-09-08T00:00:00.000Z";
		else f.chats[0].messages[0].id = "replacement";
		const [code, , stderr] = await f.startReply().result;
		expect(code).not.toBe(0);
		expect(stderr).toContain("source_changed");
		expect(f.requests.filter((request) => request.method === "POST" && request.path.endsWith("/messages"))).toEqual(
			[],
		);
		expect(f.store.pending(f.id)?.id).toBe(f.pending.id);
	});
}
