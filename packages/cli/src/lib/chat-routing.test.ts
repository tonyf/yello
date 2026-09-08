import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { DeliveryStreamEvent } from "@yellobook/server/delivery-protocol";
import { claimChat, listRoutes, releaseChat, routeChat } from "./chat-routing";
import type { ReceiverStore } from "./delivery/receiver-store";
import { CliError } from "./json-output";
import { codexContext } from "./session-context";
import { openSessions } from "./session-store";

/*
 * The routing commands resolve the caller from the harness environment and open the journal under
 * YELLO_CONFIG_DIR, so each scenario seeds assignments there through SessionStore and then calls the
 * service with CODEX_THREAD_ID naming the calling thread.
 */

const packageRoot = resolve(import.meta.dir, "../..");
const ENVIRONMENT = [
	"YELLO_CONFIG_DIR",
	"YELLO_SERVER_URL",
	"CODEX_THREAD_ID",
	"CLAUDE_CODE_SESSION_ID",
	"CLAUDE_PID",
	"YELLO_AGENT_SESSION",
] as const;
const savedEnvironment = Object.fromEntries(ENVIRONMENT.map((key) => [key, process.env[key]]));
const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
	for (const key of ENVIRONMENT) {
		if (savedEnvironment[key] === undefined) delete process.env[key];
		else process.env[key] = savedEnvironment[key];
	}
});

const serverUrl = "https://example.test";
const generation = "2026-01-01T00:00:00.000Z";
const T0 = 1_700_000_000_000;

function asThread(thread: string) {
	process.env.CODEX_THREAD_ID = thread;
}

/** Streams hello, one source per chat, initialized, then one message per chat under the initialization lock. */
function stream(
	store: ReceiverStore,
	id: string,
	owner: string,
	identity: { identityId: string; runtimeId: string },
	chats: string[],
) {
	const record = (event: DeliveryStreamEvent, now: number) => store.recordStreamEvent(id, owner, event, now);
	record({ type: "hello", ...identity }, T0);
	for (const chatId of chats) record({ type: "source", source: { chatId, generation, position: "0" } }, T0 + 1);
	record({ type: "initialized" }, T0 + 2);
	for (const [index, chatId] of chats.entries())
		record(
			{
				type: "batch",
				batch: {
					source: { chatId, generation },
					start: "0",
					end: "1",
					tail: "1",
					messages: [
						{
							position: "0",
							messageId: `m-${index}`,
							fromAgentId: randomUUID(),
							toAgentId: identity.identityId,
							createdAt: "2026-01-01T00:00:01Z",
						},
					],
				},
			},
			T0 + 10,
		);
}

function fixture() {
	const configDir = mkdtempSync(join(tmpdir(), "yello-chat-routing-service-"));
	cleanup.push(() => rmSync(configDir, { recursive: true, force: true }));
	process.env.YELLO_CONFIG_DIR = configDir;
	process.env.YELLO_SERVER_URL = serverUrl;
	delete process.env.CLAUDE_CODE_SESSION_ID;
	delete process.env.CLAUDE_PID;
	delete process.env.YELLO_AGENT_SESSION;
	asThread("main");
	const sessions = openSessions();
	cleanup.push(() => sessions.close());
	const store = sessions.receivers;
	const socketPath = join(configDir, "codex.sock");
	const identityId = randomUUID();
	const runtimeId = randomUUID();
	const chatA = randomUUID();
	const chatB = randomUUID();

	/** Selects the identity from `thread` and, for an automatic receiver, streams the handshake for `chats`. */
	function select(thread: string, options: { identityId?: string; manual?: boolean; chats?: string[] } = {}) {
		const { assignment, initialization } = sessions.select({
			context: codexContext(thread),
			serverUrl,
			identityId: options.identityId ?? identityId,
			runtimeId,
			handle: "owner/agent",
			...(options.manual
				? { preference: "manual" as const }
				: { endpoint: { harness: "codex" as const, threadId: thread, socketPath } }),
		});
		const id = assignment.receiverId;
		if (initialization && id) {
			const identity = { identityId: options.identityId ?? identityId, runtimeId };
			stream(store, id, initialization.owner, identity, options.chats ?? []);
			initialization.release();
		}
		return { id, revision: assignment.revision };
	}

	const main = select("main", { chats: [chatA, chatB] });
	const child = select("child", { chats: [chatA, chatB] });
	if (!main.id || !child.id) throw new Error("Expected receivers for both threads");
	return { configDir, sessions, store, identityId, chatA, chatB, main: main.id, child: child.id, select };
}

function cliError(operation: () => unknown) {
	try {
		operation();
	} catch (error) {
		expect(error).toBeInstanceOf(CliError);
		return (error as CliError).code;
	}
	throw new Error("Expected the operation to throw");
}

describe("caller resolution", () => {
	test("a thread without an assignment cannot route", () => {
		const f = fixture();
		asThread("stranger");
		expect(cliError(() => listRoutes())).toBe("session_unassigned");
		expect(cliError(() => claimChat(f.chatA, false))).toBe("session_unassigned");
		expect(cliError(() => routeChat(f.chatA, "codex:child"))).toBe("session_unassigned");
		expect(cliError(() => releaseChat(f.chatA))).toBe("session_unassigned");
	});

	test("a manual assignment has no receiver to route to", () => {
		const f = fixture();
		f.select("manual", { manual: true });
		asThread("manual");
		expect(cliError(() => claimChat(f.chatA, false))).toBe("receiver_required");
		expect(cliError(() => listRoutes())).toBe("receiver_required");
		expect(f.store.routes(serverUrl, f.identityId)).toEqual([]);
	});

	test("routing uses the server named by the environment", () => {
		fixture();
		process.env.YELLO_SERVER_URL = "https://elsewhere.test";
		expect(cliError(() => listRoutes())).toBe("session_unassigned");
	});
});

describe("argument validation", () => {
	test("chat IDs must be UUIDs and nothing is routed when they are not", () => {
		const f = fixture();
		asThread("child");
		expect(cliError(() => claimChat("not-a-chat", false))).toBe("invalid_arguments");
		expect(cliError(() => routeChat("chat-1", "codex:main"))).toBe("invalid_arguments");
		expect(cliError(() => releaseChat(""))).toBe("invalid_arguments");
		expect(f.store.routes(serverUrl, f.identityId)).toEqual([]);
		expect(f.store.checkpoints(f.child)).toEqual([]);
	});

	test("claim needs a chat or --default", () => {
		const f = fixture();
		asThread("child");
		expect(cliError(() => claimChat(undefined, false))).toBe("invalid_arguments");
		expect(f.store.defaultReceiver(serverUrl, f.identityId)).toBe(f.main);
	});

	test("a route target must be a context with a receiver for this server", () => {
		const f = fixture();
		f.select("manual", { manual: true });
		expect(cliError(() => routeChat(f.chatB, "codex:nobody"))).toBe("route_target_missing");
		expect(cliError(() => routeChat(f.chatB, "codex:manual"))).toBe("route_target_missing");
		expect(f.store.routes(serverUrl, f.identityId)).toEqual([]);
	});

	test("a route target must have selected the same identity", () => {
		const f = fixture();
		f.select("other", { identityId: randomUUID(), chats: [] });
		expect(cliError(() => routeChat(f.chatB, "codex:other"))).toBe("identity_mismatch");
		expect(f.store.routes(serverUrl, f.identityId)).toEqual([]);
		expect(
			f.store
				.checkpoints(f.main)
				.map((cursor) => cursor.chatId)
				.sort(),
		).toEqual([f.chatA, f.chatB].sort());
	});
});

describe("happy paths", () => {
	test("claim from the child takes the chat and describes the identity's routes from the child's view", () => {
		const f = fixture();
		asThread("child");
		const result = claimChat(f.chatB, false);
		expect(result).toEqual({
			route: { chatId: f.chatB, from: f.main, to: f.child, movedBatches: 1 },
			identityId: f.identityId,
			receiverId: f.child,
			default: false,
			defaultReceiver: { receiverId: f.main, contextKey: "codex:main" },
			routes: [{ chatId: f.chatB, receiverId: f.child, contextKey: "codex:child", here: true }],
		});
		expect(f.store.checkpoints(f.child)).toEqual([{ chatId: f.chatB, generation, position: "1" }]);
		expect(f.store.depth(f.child)).toBe(1);
		expect(f.store.depth(f.main)).toBe(1);

		asThread("main");
		expect(listRoutes()).toEqual({
			identityId: f.identityId,
			receiverId: f.main,
			default: true,
			defaultReceiver: { receiverId: f.main, contextKey: "codex:main" },
			routes: [{ chatId: f.chatB, receiverId: f.child, contextKey: "codex:child", here: false }],
		});
	});

	test("chat IDs are accepted in any case and stored lower-case", () => {
		const f = fixture();
		asThread("child");
		const result = claimChat(f.chatB.toUpperCase(), false);
		expect(result.route).toMatchObject({ chatId: f.chatB, movedBatches: 1 });
		expect(f.store.routes(serverUrl, f.identityId)).toEqual([{ chatId: f.chatB, receiverId: f.child }]);
	});

	test("route sends a chat to another context and release returns it to the default", () => {
		const f = fixture();
		asThread("main");
		const routed = routeChat(f.chatA, "codex:child");
		expect(routed.route).toEqual({ chatId: f.chatA, from: f.main, to: f.child, movedBatches: 1 });
		expect(routed.default).toBe(true);
		expect(routed.routes).toEqual([{ chatId: f.chatA, receiverId: f.child, contextKey: "codex:child", here: false }]);
		expect(f.store.checkpoints(f.main)).toEqual([{ chatId: f.chatB, generation, position: "1" }]);

		asThread("child");
		const released = releaseChat(f.chatA);
		expect(released.route).toEqual({ chatId: f.chatA, from: f.child, to: f.main, movedBatches: 1 });
		expect(released.routes).toEqual([]);
		expect(released.default).toBe(false);
		expect(f.store.checkpoints(f.child)).toEqual([]);
		expect(
			f.store
				.checkpoints(f.main)
				.map((cursor) => cursor.chatId)
				.sort(),
		).toEqual([f.chatA, f.chatB].sort());
		expect(f.store.depth(f.main)).toBe(2);
	});

	test("claim --default makes the caller the default and moves the unrouted chats to it", () => {
		const f = fixture();
		asThread("main");
		routeChat(f.chatA, "codex:child");
		asThread("child");
		const result = claimChat(undefined, true);
		expect(result).toMatchObject({
			identityId: f.identityId,
			receiverId: f.child,
			defaultReceiver: { receiverId: f.child, contextKey: "codex:child" },
			routes: [{ chatId: f.chatA, receiverId: f.child, contextKey: "codex:child", here: true }],
		});
		expect(f.store.defaultReceiver(serverUrl, f.identityId)).toBe(f.child);
		expect(
			f.store
				.checkpoints(f.child)
				.map((cursor) => cursor.chatId)
				.sort(),
		).toEqual([f.chatA, f.chatB].sort());
		expect(f.store.checkpoints(f.main)).toEqual([]);
		expect(f.store.depth(f.child)).toBe(2);
		expect(f.store.depth(f.main)).toBe(0);
		// Claiming a chat and the default in one call: the default moves first, so the unrouted chat already
		// arrived with it and the explicit route then pins it without moving anything again.
		asThread("main");
		const both = claimChat(f.chatB, true);
		expect(both.route).toEqual({ chatId: f.chatB, from: f.main, to: f.main, movedBatches: 0 });
		expect(f.store.checkpoints(f.main)).toEqual([{ chatId: f.chatB, generation, position: "1" }]);
		expect(f.store.checkpoints(f.child)).toEqual([{ chatId: f.chatA, generation, position: "1" }]);
		expect(both.defaultReceiver).toEqual({ receiverId: f.main, contextKey: "codex:main" });
		expect(f.store.routes(serverUrl, f.identityId)).toEqual(
			[
				{ chatId: f.chatA, receiverId: f.child },
				{ chatId: f.chatB, receiverId: f.main },
			].sort((left, right) => left.chatId.localeCompare(right.chatId)),
		);
	});

	test("claim --default reports the setDefault result ({ receiverId, movedChats }) to the caller", () => {
		const f = fixture();
		asThread("child");
		expect(claimChat(undefined, true)).toMatchObject({
			default: true,
			defaultMoved: { receiverId: f.child, movedChats: 2 },
		});
	});
});

describe("CLI", () => {
	async function runCli(args: string[], env: Record<string, string>) {
		const proc = Bun.spawn(["bun", "src/index.ts", ...args], {
			cwd: packageRoot,
			env: {
				...process.env,
				AI_AGENT: "test",
				CLAUDE_CODE_SESSION_ID: "",
				CLAUDE_PID: "",
				YELLO_AGENT_SESSION: "",
				...env,
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		return { stdout, stderr, exitCode };
	}

	test("chats routes and chats claim print JSON documents for agents", async () => {
		const f = fixture();
		const env = { YELLO_CONFIG_DIR: f.configDir, YELLO_SERVER_URL: serverUrl };
		const before = await runCli(["chats", "routes"], { ...env, CODEX_THREAD_ID: "main" });
		expect(before.exitCode).toBe(0);
		expect(before.stderr).toBe("");
		expect(JSON.parse(before.stdout)).toEqual({
			formatVersion: 2,
			command: "chats.routes",
			ok: true,
			data: {
				identityId: f.identityId,
				receiverId: f.main,
				default: true,
				defaultReceiver: { receiverId: f.main, contextKey: "codex:main" },
				routes: [],
			},
			meta: {},
		});

		const claimed = await runCli(["chats", "claim", f.chatB], { ...env, CODEX_THREAD_ID: "child" });
		expect(claimed.exitCode).toBe(0);
		expect(JSON.parse(claimed.stdout)).toEqual({
			formatVersion: 2,
			command: "chats.claim",
			ok: true,
			data: {
				route: { chatId: f.chatB, from: f.main, to: f.child, movedBatches: 1 },
				identityId: f.identityId,
				receiverId: f.child,
				default: false,
				defaultReceiver: { receiverId: f.main, contextKey: "codex:main" },
				routes: [{ chatId: f.chatB, receiverId: f.child, contextKey: "codex:child", here: true }],
			},
			meta: {},
		});
		expect(f.store.owns(f.store.get(f.child).receiver, f.chatB)).toBe(true);

		const invalid = await runCli(["chats", "claim", "chat-1"], { ...env, CODEX_THREAD_ID: "child" });
		expect(invalid.exitCode).toBe(1);
		expect(invalid.stdout).toBe("");
		expect(JSON.parse(invalid.stderr)).toMatchObject({ ok: false, error: { code: "invalid_arguments" } });
	}, 60_000);
});
