import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import type { DeliveryBatch, DeliveryCursor } from "@yellobook/server/delivery-protocol";
import { createNativeFixture } from "../../../e2e/native-fixture";
import { createAgentAuthClient } from "../runtime";
import { claudeContext } from "../session-context";
import { SessionStore } from "../session-store";
import { HttpDeliveryClient } from "./client";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
});
const entry = resolve(import.meta.dir, "../../index.ts");
async function fixture(options?: Parameters<typeof createNativeFixture>[1]) {
	const root = mkdtempSync("/tmp/yello-source-recovery-");
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const f = await createNativeFixture(root, options);
	cleanup.push(f.close);
	const context = claudeContext("source-recovery");
	const sessions = new SessionStore(f.store);
	const assignment = sessions.select({
		context,
		serverUrl: f.serverUrl,
		identityId: f.profiles[0].id,
		runtimeId: f.profiles[0].agentAuthId,
		handle: f.profiles[0].handle,
		endpoint: { harness: "claude", sessionId: "source-recovery" },
	});
	if (!assignment.receiverId) throw new Error("Missing fixture receiver");
	const id = assignment.receiverId;
	const cursor = { chatId: f.chats[0].chatId, generation: f.chats[0].generation, position: "0" };
	f.store.streamSource(id, cursor);
	f.store.initialized(id, Date.now());
	f.store.disable(id);
	async function run(args: string[], extraEnv: Record<string, string> = {}) {
		const child = Bun.spawn([process.execPath, entry, ...args], {
			cwd: root,
			env: {
				...process.env,
				AI_AGENT: "test",
				YELLO_CONFIG_DIR: root,
				YELLO_SERVER_URL: f.serverUrl,
				YELLO_SENTRY_DSN: "",
				CODEX_THREAD_ID: "",
				YELLO_AGENT_SESSION: "",
				CLAUDE_CODE_SESSION_ID: "source-recovery",
				YELLO_NATIVE_CONTEXT: context.key,
				...extraEnv,
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		const [code, stdout, stderr] = await Promise.all([
			child.exited,
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
		]);
		return { code, stderr, result: JSON.parse(stdout || stderr) };
	}
	const forget = (receiverId = id) =>
		run(["delivery", "forget-source", "--receiver", receiverId, "--chat", cursor.chatId]);
	return { ...f, id, assignment, cursor, run, forget };
}

function batch(cursor: DeliveryCursor, identityId: string): DeliveryBatch {
	return {
		source: { chatId: cursor.chatId, generation: cursor.generation },
		start: cursor.position,
		end: String(BigInt(cursor.position) + 1n),
		tail: String(BigInt(cursor.position) + 1n),
		messages: [
			{
				position: cursor.position,
				messageId: crypto.randomUUID(),
				fromAgentId: crypto.randomUUID(),
				toAgentId: identityId,
				createdAt: cursor.generation,
			},
		],
	};
}

test.each(["received", "retry"] as const)("batch resolution %s requires the owning context", async (action) => {
	const f = await fixture();
	f.store.enqueue(f.id, [batch(f.cursor, f.profiles[0].id)], Date.now());
	const pending = f.store.pending(f.id);
	if (!pending) throw new Error("Missing batch");
	f.store.enable(f.id);
	f.store.transition(f.id, pending.id, "submitting");
	f.store.disable(f.id);
	const args = ["delivery", "resolve", "--receiver", f.id, "--batch", pending.id, "--action", action];
	for (const context of [
		{ CLAUDE_CODE_SESSION_ID: "sibling", YELLO_NATIVE_CONTEXT: "claude:sibling:main" },
		{ CLAUDE_CODE_SESSION_ID: "", YELLO_NATIVE_CONTEXT: "" },
	]) {
		const denied = await f.run(args, context);
		expect(denied.code).not.toBe(0);
		expect(f.store.pending(f.id)).toMatchObject({ id: pending.id, phase: "submitting" });
		expect(f.store.checkpoints(f.id)).toEqual([f.cursor]);
	}
	const resolved = await f.run(args);
	expect(resolved.code, resolved.stderr).toBe(0);
	if (action === "received") {
		expect(f.store.pending(f.id)).toBeNull();
		expect(f.store.checkpoints(f.id)[0].position).toBe("1");
	} else {
		expect(f.store.pending(f.id)?.phase).toBe("prepared");
		expect(f.store.checkpoints(f.id)).toEqual([f.cursor]);
	}
});

test("explicit source recovery removes only the unavailable chat's unsent batch and checkpoint", async () => {
	const f = await fixture();
	const retained = { ...f.cursor, chatId: crypto.randomUUID(), position: "7" };
	f.store.streamSource(f.id, retained);
	f.store.enqueue(f.id, [batch(f.cursor, f.profiles[0].id), batch(retained, f.profiles[0].id)], Date.now());
	f.chats.splice(0, 1);
	const result = await f.forget();
	expect(result.code, result.stderr).toBe(0);
	expect(result.result.data.removedBatches).toBe(1);
	expect(f.store.checkpoints(f.id)).toEqual([retained]);
	expect(f.store.pending(f.id)).toMatchObject({ phase: "prepared", batch: { source: { chatId: retained.chatId } } });
	expect(f.store.get(f.id).enabled).toBe(false);
	const status = await f.run(["delivery", "status", "--receiver", f.id]);
	expect(status.result.data[0].checkpoints).toEqual([retained]);
});

test.each([
	"submitting",
	"accepted",
] as const)("source recovery preserves a %s batch until explicitly resolved", async (phase) => {
	const f = await fixture();
	f.store.enqueue(f.id, [batch(f.cursor, f.profiles[0].id)], Date.now());
	const pending = f.store.pending(f.id);
	if (!pending) throw new Error("Missing fixture batch");
	f.store.enable(f.id);
	f.store.transition(f.id, pending.id, "submitting");
	if (phase === "accepted") f.store.transition(f.id, pending.id, phase, { harness: "claude" });
	f.store.disable(f.id);
	const reset = await f.run([
		"delivery",
		"forget-source",
		"--receiver",
		f.id,
		"--chat",
		f.cursor.chatId,
		"--reset-to-tail",
	]);
	expect(reset.code).not.toBe(0);
	expect(f.store.pending(f.id)).toMatchObject({ id: pending.id, phase });
	f.chats.splice(0, 1);
	const result = await f.forget();
	expect(result.code).not.toBe(0);
	expect(f.store.pending(f.id)).toMatchObject({ id: pending.id, phase });
	expect(f.store.checkpoints(f.id)).toEqual([f.cursor]);
	f.store.resolve(f.id, pending.id, "received");
	expect((await f.forget()).code).toBe(0);
	expect(f.store.checkpoints(f.id)).toEqual([]);
});

test("source recovery rejects an active receiver before making a network request", async () => {
	const f = await fixture();
	f.store.enable(f.id);
	f.chats.splice(0, 1);
	const result = await f.forget();
	expect(result.result.error.code).toBe("receiver_enabled");
	expect(f.requests).toEqual([]);
	expect(f.store.checkpoints(f.id)).toEqual([f.cursor]);
});

test("source recovery retains available chats and refuses another execution context", async () => {
	const f = await fixture();
	expect((await f.forget()).result.error.code).toBe("receiver_source_available");
	const other = await f.run(["delivery", "forget-source", "--receiver", f.id, "--chat", f.cursor.chatId], {
		CLAUDE_CODE_SESSION_ID: "sibling",
		YELLO_NATIVE_CONTEXT: "claude:sibling:main",
	});
	expect(other.result.error.code).toBe("receiver_session_mismatch");
	expect(f.store.checkpoints(f.id)).toEqual([f.cursor]);
});

test("source recovery preserves checkpoints when runtime authorization fails", async () => {
	const f = await fixture();
	f.chats.splice(0, 1);
	f.revoked.add(f.profiles[0].agentAuthId);
	expect((await f.forget()).code).not.toBe(0);
	expect(f.store.checkpoints(f.id)).toEqual([f.cursor]);
});

test.each(["generation", "position"])("explicit source recovery retires an invalid %s", async (invalid) => {
	const f = await fixture();
	const retained = { ...f.cursor, chatId: crypto.randomUUID(), position: "7" };
	f.chats.push({
		...f.chats[0],
		chatId: retained.chatId,
		messages: Array.from({ length: 7 }, () => ({ id: crypto.randomUUID(), content: "Retained" })),
	});
	f.store.streamSource(f.id, retained);
	if (invalid === "generation") f.chats[0].generation = "2026-01-01T00:00:00.000Z";
	else f.store.db.query("UPDATE source SET position='7' WHERE receiver_id=? AND chat_id=?").run(f.id, f.cursor.chatId);
	const result = await f.forget();
	expect(result.code, result.stderr).toBe(0);
	expect(f.store.checkpoints(f.id)).toEqual([retained]);
	const auth = createAgentAuthClient(f.storage, {}, f.serverUrl);
	const client = new HttpDeliveryClient(f.store.get(f.id).receiver, auth);
	const sources: DeliveryCursor[] = [];
	try {
		for await (const event of client.subscribe(f.store.subscriptionRequest(f.id))) {
			if (event.type === "source") sources.push(event.source);
			if (event.type === "initialized") break;
		}
	} finally {
		client.close();
		auth.destroy();
	}
	expect(sources).toContainEqual(retained);
	expect(sources).toContainEqual({ chatId: f.cursor.chatId, generation: f.chats[0].generation, position: "0" });
});

test("source recovery preserves checkpoints when the delivery server is unavailable", async () => {
	const f = await fixture();
	const unavailable = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: () => new Response("Unavailable", { status: 503 }),
	});
	cleanup.push(() => unavailable.stop(true));
	const original = f.store.get(f.id).receiver;
	const assignment = new SessionStore(f.store).select({
		context: claudeContext("source-recovery"),
		serverUrl: unavailable.url.origin,
		identityId: original.identityId,
		runtimeId: original.runtimeId,
		handle: original.handle,
		endpoint: original.endpoint,
		preference: "paused",
	});
	const id = assignment.receiverId;
	if (!id) throw new Error("Expected receiver");
	f.store.streamSource(id, f.cursor);
	f.store.disable(id);
	expect((await f.forget(id)).code).not.toBe(0);
	expect(f.store.checkpoints(id)).toEqual([f.cursor]);
});

test("explicit source recovery retires a missing backing stream", async () => {
	const f = await fixture({
		beforeDeliverySources: async () => {
			throw new Error("source_missing");
		},
	});
	const result = await f.forget();
	expect(result.code, result.stderr).toBe(0);
	expect(f.store.checkpoints(f.id)).toEqual([]);
});

test.each([
	"source_gap",
	"source_record_invalid",
])("explicit tail reset recovers %s that metadata validation cannot detect", async (code) => {
	const f = await fixture({ readFailure: (cursor) => (BigInt(cursor.position) < 3n ? code : undefined) });
	f.chats[0].messages = Array.from({ length: 3 }, () => ({ id: crypto.randomUUID(), content: "Old history" }));
	const retained = { ...f.cursor, chatId: crypto.randomUUID(), position: "7" };
	f.chats.push({
		...f.chats[0],
		chatId: retained.chatId,
		messages: Array.from({ length: 7 }, () => ({ id: crypto.randomUUID(), content: "Retained" })),
	});
	f.store.streamSource(f.id, retained);
	const auth = createAgentAuthClient(f.storage, {}, f.serverUrl);
	const client = new HttpDeliveryClient(f.store.get(f.id).receiver, auth);
	try {
		await client.validate(f.cursor); // A source event is metadata, not proof that history is readable.
		let failed: unknown;
		try {
			for await (const _ of client.subscribe(f.store.subscriptionRequest(f.id))) {
				/* Read through the source metadata. */
			}
		} catch (error) {
			failed = error;
		}
		expect(failed).toMatchObject({ code });
		expect((await f.forget()).result.error.code).toBe("receiver_source_available");
		expect(f.store.checkpoints(f.id)).toContainEqual(f.cursor);
		const result = await f.run([
			"delivery",
			"forget-source",
			"--receiver",
			f.id,
			"--chat",
			f.cursor.chatId,
			"--reset-to-tail",
		]);
		expect(result.code, result.stderr).toBe(0);
		expect(result.result.data.checkpoint).toEqual({ ...f.cursor, position: "3" });
		expect(f.store.checkpoints(f.id)).toContainEqual(retained);
		f.chats[0].messages.push({ id: crypto.randomUUID(), content: "After recovery" });
		for await (const event of client.subscribe(f.store.subscriptionRequest(f.id))) {
			if (event.type !== "batch") continue;
			expect(event.batch).toMatchObject({ start: "3", end: "4" });
			break;
		}
	} finally {
		client.close();
		auth.destroy();
	}
});
