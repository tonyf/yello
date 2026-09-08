import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeliveryBatch, DeliveryStreamEvent } from "@yellobook/server/delivery-protocol";
import { MAX_OFFERS, REOFFER_MS } from "./delivery/constants";
import { DeliveryDatabase, databasePath } from "./delivery/database";
import type { Endpoint } from "./delivery/types";
import { hooksInstalled, installNative, nativeHook } from "./native-integration";
import { claudeContext, codexContext, type SessionContext } from "./session-context";
import { SessionStore } from "./session-store";

const identityId = "10000000-0000-4000-8000-000000000001";
const runtimeId = "20000000-0000-4000-8000-000000000001";
const peerId = "10000000-0000-4000-8000-000000000002";
const chatId = "30000000-0000-4000-8000-000000000001";
const generation = "2026-09-07T00:00:00.000Z";
const serverUrl = "https://yello.test";
const NOW = 3_000_000;

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function setEnv(name: string, value: string | undefined) {
	const previous = process.env[name];
	if (value === undefined) delete process.env[name];
	else process.env[name] = value;
	cleanups.push(() => {
		if (previous === undefined) delete process.env[name];
		else process.env[name] = previous;
	});
}

function directory(prefix = "yello-native-") {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

/** An isolated config directory for hooks that open the delivery database themselves. */
function configDirectory() {
	const dir = directory("yello-native-config-");
	setEnv("YELLO_CONFIG_DIR", dir);
	setEnv("YELLO_SERVER_URL", serverUrl);
	setEnv("CLAUDE_PID", undefined);
	return dir;
}

/** Hook outputs are unions; tests read them through one loose shape. */
type HookResult = {
	hookSpecificOutput?: { hookEventName?: string; additionalContext?: string };
	decision?: string;
	reason?: string;
};
const hook = async (harness: "codex" | "claude", input: Parameters<typeof nativeHook>[1]) =>
	(await nativeHook(harness, input)) as HookResult;
const NATIVE_EVENTS = ["SessionStart", "SubagentStart", "UserPromptSubmit", "Stop"];

function readConfig(path: string) {
	return JSON.parse(readFileSync(path, "utf8"));
}

type Handler = { type?: string; command?: string; timeout?: number };
type Group = { matcher?: string; hooks: Handler[] };
function ownedGroups(config: { hooks?: Record<string, Group[]> }, harness: "codex" | "claude") {
	const marker = ` # yello-native:${harness}`;
	const result: Record<string, Group[]> = {};
	for (const [event, groups] of Object.entries(config.hooks ?? {})) {
		const owned = groups.filter((group) => group.hooks.some((handler) => handler.command?.endsWith(marker)));
		if (owned.length) result[event] = owned;
	}
	return result;
}

describe("installNative", () => {
	test.each([
		"codex",
		"claude",
	] as const)("%s install writes one owned handler for each lifecycle and boundary event and nothing else", (harness) => {
		const path = join(directory(), harness === "codex" ? "hooks.json" : "settings.json");
		const result = installNative(harness, path);
		expect(result).toMatchObject({ harness, configPath: path, state: "installed" });
		expect(result.events).toEqual(NATIVE_EVENTS);
		const config = readConfig(path);
		expect(Object.keys(config.hooks).sort()).toEqual([...NATIVE_EVENTS].sort());
		for (const event of result.events) {
			expect(config.hooks[event]).toHaveLength(1);
			const [group] = config.hooks[event];
			expect(group).not.toHaveProperty("matcher");
			expect(group.hooks).toHaveLength(1);
			const [handler] = group.hooks;
			expect(handler).toMatchObject({ type: "command", timeout: 10 });
			expect(handler.command.startsWith("exec ")).toBe(true);
			expect(handler.command.endsWith(` # yello-native:${harness}`)).toBe(true);
			expect(handler.command).toContain(`'hook' 'run' '--harness' '${harness}'`);
		}
		// Subagents act as their parent, so no tool call is rewritten and no permission rule is needed.
		expect(config.hooks.PreToolUse).toBeUndefined();
		expect(config.permissions).toBeUndefined();
		expect(JSON.stringify(config)).not.toContain("YELLO_NATIVE_CONTEXT");
		expect(statSync(path).mode & 0o777).toBe(0o600);
	});

	test("reinstalling is idempotent: no duplicate handlers", () => {
		const path = join(directory(), "settings.json");
		installNative("claude", path);
		const first = readFileSync(path, "utf8");
		installNative("claude", path);
		installNative("claude", path);
		expect(readFileSync(path, "utf8")).toBe(first);
		const config = readConfig(path);
		expect(Object.keys(ownedGroups(config, "claude")).sort()).toEqual([...NATIVE_EVENTS].sort());
		for (const groups of Object.values(ownedGroups(config, "claude"))) expect(groups).toHaveLength(1);
	});

	test("preserves unrelated hooks, matchers, permissions, and top-level settings", () => {
		const path = join(directory(), "settings.json");
		const keep = { type: "command", command: "echo keep-me", timeout: 2 };
		const stale = { type: "command", command: "exec /old/yello hook run # yello-native:claude" };
		const permissions = { allow: ["Bash(ls *)", "Bash(export YELLO_NATIVE_CONTEXT=*)"], deny: ["Bash(rm *)"] };
		writeFileSync(
			path,
			JSON.stringify({
				model: "opus",
				permissions,
				hooks: {
					PreToolUse: [
						{ matcher: "Bash", hooks: [keep, stale] },
						{ matcher: "Write", hooks: [stale] },
					],
					Stop: [{ hooks: [keep] }],
					Notification: [{ hooks: [keep] }],
				},
			}),
		);
		installNative("claude", path);
		const config = readConfig(path);
		expect(config.model).toBe("opus");
		// Permissions are the user's: an old stamp rule is neither required nor removed.
		expect(config.permissions).toEqual(permissions);
		expect(config.hooks.Notification).toEqual([{ hooks: [keep] }]);
		// The unrelated Bash handler stays in its original group; stale owned handlers (and a group left
		// empty by their removal) are gone, and no PreToolUse handler is installed in their place.
		expect(config.hooks.PreToolUse).toEqual([{ matcher: "Bash", hooks: [keep] }]);
		expect(config.hooks.Stop[0]).toEqual({ hooks: [keep] });
		expect(config.hooks.Stop).toHaveLength(2);
		const commands = JSON.stringify(config.hooks);
		expect(commands).not.toContain("/old/yello");
		expect(commands.split("# yello-native:claude").length - 1).toBe(NATIVE_EVENTS.length);
	});

	test("neither harness touches permissions, and both can share one file", () => {
		const path = join(directory(), "hooks.json");
		writeFileSync(path, JSON.stringify({ permissions: { allow: ["Bash(ls *)"] } }));
		installNative("codex", path);
		expect(readConfig(path).permissions).toEqual({ allow: ["Bash(ls *)"] });
		installNative("claude", path);
		installNative("codex", path);
		const config = readConfig(path);
		expect(Object.keys(ownedGroups(config, "codex")).sort()).toEqual([...NATIVE_EVENTS].sort());
		expect(Object.keys(ownedGroups(config, "claude")).sort()).toEqual([...NATIVE_EVENTS].sort());
		for (const event of NATIVE_EVENTS) expect(config.hooks[event]).toHaveLength(2);
		expect(config.permissions).toEqual({ allow: ["Bash(ls *)"] });
	});

	test("creates the parent directory and rejects configurations that are not hook maps", () => {
		const nested = join(directory(), "deep", "er", "settings.json");
		installNative("claude", nested);
		expect(existsSync(nested)).toBe(true);
		const invalid = join(directory(), "settings.json");
		writeFileSync(invalid, JSON.stringify(["not", "an", "object"]));
		expect(() => installNative("claude", invalid)).toThrow("not a JSON object");
		writeFileSync(invalid, JSON.stringify({ hooks: { Stop: [{ nope: true }] } }));
		expect(() => installNative("claude", invalid)).toThrow("Invalid Stop hooks");
		writeFileSync(invalid, "{ not json");
		expect(() => installNative("claude", invalid)).toThrow();
	});
});

describe("hooksInstalled", () => {
	test("reports per harness and tolerates missing or invalid files", () => {
		const path = join(directory(), "settings.json");
		expect(hooksInstalled("claude", path)).toBe(false);
		expect(hooksInstalled("codex", path)).toBe(false);
		installNative("claude", path);
		expect(hooksInstalled("claude", path)).toBe(true);
		expect(hooksInstalled("codex", path)).toBe(false);
		installNative("codex", path);
		expect(hooksInstalled("codex", path)).toBe(true);
		writeFileSync(path, "{ broken");
		expect(hooksInstalled("claude", path)).toBe(false);
		writeFileSync(path, JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: "echo other" }] }] } }));
		expect(hooksInstalled("claude", path)).toBe(false);
	});
});

function batch(index: number): DeliveryBatch {
	const start = String(index);
	const end = String(index + 1);
	return {
		source: { chatId, generation },
		start,
		end,
		tail: end,
		messages: [
			{ position: start, messageId: `m${index}`, fromAgentId: peerId, toAgentId: identityId, createdAt: generation },
		],
	};
}

/** A receiver in the hook's own config directory, initialized with `batches` queued events. */
function assigned(dir: string, context: SessionContext, endpoint: Endpoint, batches = 1) {
	const sessions = new SessionStore(DeliveryDatabase.open(databasePath()));
	cleanups.push(() => sessions.close());
	const { assignment, initialization } = sessions.select({
		context,
		serverUrl,
		identityId,
		runtimeId,
		handle: "owner/agent",
		endpoint,
	});
	const store = sessions.receivers;
	const id = assignment.receiverId;
	if (!id || !initialization) throw new Error("Expected an initializing receiver");
	const record = (event: DeliveryStreamEvent) => store.recordStreamEvent(id, initialization.owner, event, NOW);
	record({ type: "hello", identityId, runtimeId });
	record({ type: "source", source: { chatId, generation, position: "0" } });
	record({ type: "initialized" });
	for (let index = 0; index < batches; index++) record({ type: "batch", batch: batch(index) });
	initialization.release();
	expect(databasePath().startsWith(dir)).toBe(true);
	return { sessions, store, id, assignment };
}

/** Hold the endpoint lock in this process so the hook sees a running worker and skips its catch-up read. */
function holdLock(store: SessionStore["receivers"], id: string) {
	const lock = store.acquire(id);
	cleanups.push(() => lock.release());
	return lock;
}

/** Row counts of every non-empty table, so a test can assert that a hook wrote nothing at all. */
function rowCounts(sessions: SessionStore) {
	const handle = sessions.database.handle;
	const counts: Record<string, number> = {};
	for (const { name } of handle
		.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
		.all()) {
		const n = handle.query<{ n: number }, []>(`SELECT count(*) AS n FROM "${name}"`).get()?.n ?? 0;
		if (n) counts[name] = n;
	}
	return counts;
}

describe("nativeHook lifecycle", () => {
	test("Codex SessionStart without an assignment reports the context as unassigned", async () => {
		configDirectory();
		const result = await hook("codex", { hook_event_name: "SessionStart", session_id: "thread-1" });
		expect(result).toEqual({
			hookSpecificOutput: {
				hookEventName: "SessionStart",
				additionalContext: expect.stringContaining("Yello context codex:thread-1 is unassigned"),
			},
		});
		expect(JSON.stringify(result)).toContain("yello agent use <owner/agent>");
	});

	test("SessionStart with an assignment names the identity and preference", async () => {
		const dir = configDirectory();
		const context = codexContext("thread-1");
		assigned(dir, context, { harness: "codex", threadId: "thread-1", socketPath: join(dir, "missing.sock") });
		const result = await hook("codex", { hook_event_name: "SessionStart", session_id: "thread-1" });
		const text = result.hookSpecificOutput?.additionalContext ?? "";
		expect(text).toContain("has identity owner/agent");
		expect(text).toContain("receive preference auto");
	});

	test("Codex SubagentStart describes the subagent thread as its own unassigned context and writes nothing", async () => {
		const dir = configDirectory();
		const result = await hook("codex", {
			hook_event_name: "SubagentStart",
			session_id: "parent-thread",
			agent_id: "child-thread",
		});
		expect(result.hookSpecificOutput?.hookEventName).toBe("SubagentStart");
		const text = result.hookSpecificOutput?.additionalContext ?? "";
		expect(text).toContain(
			"Yello context codex:child-thread belongs to this Codex subagent thread and is unassigned",
		);
		expect(text).toContain("yello agent use <owner/agent>");
		expect(text).toContain("turn boundaries");
		expect(text).not.toContain("parent-thread");
		const sessions = new SessionStore(DeliveryDatabase.open(databasePath()));
		cleanups.push(() => sessions.close());
		expect(rowCounts(sessions)).toEqual({});
		expect(sessions.get("codex:child-thread", serverUrl)).toBeNull();
		expect(sessions.get("codex:parent-thread", serverUrl)).toBeNull();
		// The thread is an ordinary Codex context: it can select an identity with automatic delivery.
		const { assignment, initialization } = sessions.select({
			context: codexContext("child-thread"),
			serverUrl,
			identityId,
			runtimeId,
			handle: "owner/agent",
			endpoint: { harness: "codex", threadId: "child-thread", socketPath: join(dir, "x.sock") },
		});
		initialization?.release();
		expect(assignment).toMatchObject({ state: "active", preference: "auto" });
		expect(assignment.receiverId).toBeTruthy();
	});

	test("Claude SubagentStart describes the shared main context and registers nothing", async () => {
		configDirectory();
		setEnv("CLAUDE_PID", "4242");
		const result = await hook("claude", {
			hook_event_name: "SubagentStart",
			session_id: "session-1",
			agent_id: "agent-1",
		});
		expect(result.hookSpecificOutput?.hookEventName).toBe("SubagentStart");
		const text = result.hookSpecificOutput?.additionalContext ?? "";
		expect(text).toContain("Yello context claude:session-1:main is shared with this subagent");
		expect(text).toContain("main session's identity");
		expect(text).toContain("only the main session receives messages");
		expect(text).not.toContain("agent-1");
		const sessions = new SessionStore(DeliveryDatabase.open(databasePath()));
		cleanups.push(() => sessions.close());
		expect(rowCounts(sessions)).toEqual({});
		expect(sessions.nativeSession(4242)).toBeNull();
	});

	test("Claude SessionStart registers the native session for CLAUDE_PID and a later session supersedes it", async () => {
		const dir = configDirectory();
		setEnv("CLAUDE_PID", "4242");
		const first = claudeContext("session-1");
		const { sessions, store, id } = assigned(dir, first, { harness: "claude", sessionId: "session-1" }, 0);
		const started = await hook("claude", { hook_event_name: "SessionStart", session_id: "session-1" });
		expect(started.hookSpecificOutput?.additionalContext).toContain("has identity owner/agent");
		expect(sessions.nativeSession(4242)).toBe(first.key);
		expect(sessions.isNativeSessionCurrent(first.key, 4242)).toBe(true);
		// /clear: the same harness process starts a new main session.
		await hook("claude", { hook_event_name: "SessionStart", session_id: "session-2" });
		expect(sessions.nativeSession(4242)).toBe(claudeContext("session-2").key);
		expect(sessions.isNativeSessionCurrent(first.key, 4242)).toBe(false);
		expect(sessions.isNativeSessionCurrent(claudeContext("session-2").key, 4242)).toBe(true);
		expect(store.get(id).status).toMatchObject({ state: "idle", code: "claude_session_changed" });
		// Another harness process is tracked separately.
		setEnv("CLAUDE_PID", "5151");
		await hook("claude", { hook_event_name: "SessionStart", session_id: "session-3" });
		expect(sessions.nativeSession(4242)).toBe(claudeContext("session-2").key);
		expect(sessions.nativeSession(5151)).toBe(claudeContext("session-3").key);
	});

	test("PreToolUse and unknown events return an empty response for both harnesses", async () => {
		configDirectory();
		expect(await hook("codex", { hook_event_name: "Notification", session_id: "t" })).toEqual({});
		expect(await hook("claude", { hook_event_name: "PostToolUse", session_id: "s", agent_id: "a" })).toEqual({});
		expect(await hook("claude", {})).toEqual({});
		for (const harness of ["codex", "claude"] as const)
			expect(
				await hook(harness, {
					hook_event_name: "PreToolUse",
					session_id: "s",
					agent_id: "a",
					tool_name: "Bash",
					tool_input: { command: "true" },
				} as Parameters<typeof nativeHook>[1]),
			).toEqual({});
	});

	test("rejects hook input without a safe session or agent ID", async () => {
		configDirectory();
		await expect(hook("codex", { hook_event_name: "SessionStart" })).rejects.toThrow(
			"valid native session or agent ID",
		);
		await expect(hook("codex", { hook_event_name: "Stop", session_id: "bad id" })).rejects.toThrow(
			"valid native session or agent ID",
		);
		await expect(hook("codex", { hook_event_name: "SubagentStart", session_id: "parent" })).rejects.toThrow(
			"valid native session or agent ID",
		);
		await expect(
			hook("codex", { hook_event_name: "SubagentStart", session_id: "parent", agent_id: "bad id" }),
		).rejects.toThrow("valid native session or agent ID");
		await expect(hook("claude", { hook_event_name: "SubagentStart", agent_id: "a" })).rejects.toThrow(
			"valid native session or agent ID",
		);
	});
});

describe("nativeHook turn boundary", () => {
	test("UserPromptSubmit and Stop return nothing without an assignment or with a manual preference", async () => {
		const dir = configDirectory();
		expect(await hook("codex", { hook_event_name: "UserPromptSubmit", session_id: "thread-1" })).toEqual({});
		expect(await hook("codex", { hook_event_name: "Stop", session_id: "thread-1" })).toEqual({});
		const context = codexContext("thread-1");
		const { sessions } = assigned(dir, context, {
			harness: "codex",
			threadId: "thread-1",
			socketPath: join(dir, "x.sock"),
		});
		sessions.setPreference(context.key, serverUrl, "manual");
		expect(await hook("codex", { hook_event_name: "UserPromptSubmit", session_id: "thread-1" })).toEqual({});
		expect(await hook("codex", { hook_event_name: "Stop", session_id: "thread-1" })).toEqual({});
	});

	test("UserPromptSubmit offers the queued head as additional context and records the hook offer", async () => {
		const dir = configDirectory();
		const context = codexContext("thread-1");
		const { store, id, assignment } = assigned(dir, context, {
			harness: "codex",
			threadId: "thread-1",
			socketPath: join(dir, "x.sock"),
		});
		holdLock(store, id);
		const result = await hook("codex", { hook_event_name: "UserPromptSubmit", session_id: "thread-1" });
		const content = result.hookSpecificOutput?.additionalContext;
		expect(result.hookSpecificOutput?.hookEventName).toBe("UserPromptSubmit");
		expect(result).not.toHaveProperty("decision");
		const document = JSON.parse(content ?? "");
		const head = store.head(id);
		if (head?.phase !== "offered") throw new Error("Expected the head to be offered");
		expect(document).toMatchObject({
			type: "yello.delivery",
			batchId: head.id,
			receiverId: id,
			assignmentRevision: assignment.revision,
			readCommand: `yello delivery read --receiver ${id} --batch ${head.id} --revision ${assignment.revision}`,
			acknowledgeCommand: `yello delivery ack --receiver ${id} --batch ${head.id} --revision ${assignment.revision}`,
		});
		expect(head.offer).toMatchObject({ via: "hook", event: "UserPromptSubmit" });
		expect(head.offers).toBe(1);
		expect(store.get(id).status).toEqual({ state: "awaiting_receipt" });
		expect(store.get(id).enabled).toBe(true);
		// Inside the receipt window the same head is not repeated.
		expect(await hook("codex", { hook_event_name: "UserPromptSubmit", session_id: "thread-1" })).toEqual({});
		expect(store.head(id)?.offers).toBe(1);
	});

	test("Stop blocks the stop with the event as the continuation reason and honors stop_hook_active", async () => {
		const dir = configDirectory();
		const context = codexContext("thread-1");
		const { store, id } = assigned(
			dir,
			context,
			{ harness: "codex", threadId: "thread-1", socketPath: join(dir, "x.sock") },
			2,
		);
		holdLock(store, id);
		const result = await hook("codex", { hook_event_name: "Stop", session_id: "thread-1" });
		expect(result.decision).toBe("block");
		const reason = result.reason ?? "";
		expect(reason.startsWith("Yello delivered an event before this turn ended.")).toBe(true);
		const document = JSON.parse(reason.slice(reason.indexOf("\n") + 1));
		const head = store.head(id);
		if (head?.phase !== "offered") throw new Error("Expected the head to be offered");
		expect(document).toMatchObject({ type: "yello.delivery", batchId: head.id, start: "0", end: "1" });
		expect(head.offer).toMatchObject({ via: "hook", event: "Stop" });
		// The continuation turn ends: stop_hook_active must not loop on the same outstanding offer.
		expect(await hook("codex", { hook_event_name: "Stop", session_id: "thread-1", stop_hook_active: true })).toEqual(
			{},
		);
		expect(store.head(id)?.offers).toBe(1);
		// Acknowledging must not turn the backlog into an endless chain of Stop continuations.
		expect(store.acknowledge(id, head.id, NOW)).toBe(true);
		const next = await hook("codex", {
			hook_event_name: "Stop",
			session_id: "thread-1",
			stop_hook_active: true,
		});
		expect(next).toEqual({});
		expect(store.head(id)).toMatchObject({ phase: "queued", offers: 0 });
		const prompt = await hook("codex", { hook_event_name: "UserPromptSubmit", session_id: "thread-1" });
		expect(JSON.parse(prompt.hookSpecificOutput?.additionalContext ?? "")).toMatchObject({ start: "1", end: "2" });
		expect(store.head(id)?.id).not.toBe(head.id);
	});

	test("a Claude main session is served only while it is the current session for the harness process", async () => {
		const dir = configDirectory();
		setEnv("CLAUDE_PID", "4242");
		const context = claudeContext("session-1");
		const { sessions, store, id } = assigned(dir, context, { harness: "claude", sessionId: "session-1" });
		holdLock(store, id);
		sessions.registerNativeSession(4242, claudeContext("session-2").key);
		expect(await hook("claude", { hook_event_name: "UserPromptSubmit", session_id: "session-1" })).toEqual({});
		expect(store.head(id)?.phase).toBe("queued");
		sessions.registerNativeSession(4242, context.key);
		const result = await hook("claude", { hook_event_name: "UserPromptSubmit", session_id: "session-1" });
		expect(result.hookSpecificOutput?.additionalContext).toContain('"type":"yello.delivery"');
		expect(store.head(id)?.phase).toBe("offered");
	});

	test("a Claude subagent's turn boundaries carry nothing and leave the main session's head queued", async () => {
		const dir = configDirectory();
		setEnv("CLAUDE_PID", "4242");
		const context = claudeContext("session-1");
		const { sessions, store, id } = assigned(dir, context, { harness: "claude", sessionId: "session-1" });
		holdLock(store, id);
		sessions.registerNativeSession(4242, context.key);
		expect(store.head(id)?.phase).toBe("queued");
		const subagent = { session_id: "session-1", agent_id: "agent-1" };
		expect(await hook("claude", { hook_event_name: "UserPromptSubmit", ...subagent })).toEqual({});
		expect(await hook("claude", { hook_event_name: "Stop", ...subagent })).toEqual({});
		expect(await hook("claude", { hook_event_name: "Stop", ...subagent, stop_hook_active: true })).toEqual({});
		expect(store.head(id)?.phase).toBe("queued");
		expect(store.head(id)?.offers).toBe(0);
		expect(store.get(id).status).not.toEqual({ state: "awaiting_receipt" });
		// The main session's next boundary offers the same head, so nothing was consumed by the subagent.
		const result = await hook("claude", { hook_event_name: "UserPromptSubmit", session_id: "session-1" });
		expect(result.hookSpecificOutput?.additionalContext).toContain('"type":"yello.delivery"');
		expect(store.head(id)).toMatchObject({ phase: "offered", offers: 1, offer: { via: "hook" } });
	});

	test("a Codex boundary serves the session_id thread whether or not an agent_id is present", async () => {
		const dir = configDirectory();
		const context = codexContext("child-thread");
		const { store, id } = assigned(dir, context, {
			harness: "codex",
			threadId: "child-thread",
			socketPath: join(dir, "x.sock"),
		});
		holdLock(store, id);
		const result = await hook("codex", {
			hook_event_name: "UserPromptSubmit",
			session_id: "child-thread",
			agent_id: "child-thread",
		});
		expect(result.hookSpecificOutput?.additionalContext).toContain('"type":"yello.delivery"');
		expect(store.head(id)).toMatchObject({ phase: "offered", offers: 1, offer: { via: "hook" } });
	});

	test("an overdue head after MAX_OFFERS yields nothing and marks the receiver for attention", async () => {
		const dir = configDirectory();
		const context = codexContext("thread-1");
		const { store, id } = assigned(dir, context, {
			harness: "codex",
			threadId: "thread-1",
			socketPath: join(dir, "x.sock"),
		});
		holdLock(store, id);
		const head = store.head(id);
		if (!head) throw new Error("Expected a head");
		for (let offer = 0; offer < MAX_OFFERS; offer++)
			expect(store.offered(id, head.id, { via: "hook", at: NOW - (MAX_OFFERS - offer) * REOFFER_MS - 1 })).toBe(
				true,
			);
		// The last recorded offer is already older than REOFFER_MS, so the hook sees an overdue head.
		expect(await hook("codex", { hook_event_name: "UserPromptSubmit", session_id: "thread-1" })).toEqual({});
		expect(store.get(id).status).toMatchObject({ state: "needs_attention", code: "receipt_overdue" });
		expect(store.head(id)?.offers).toBe(MAX_OFFERS);
	});

	test("without a running worker and without credentials the hook stops the receiver, offers nothing, and does not fail the turn", async () => {
		const dir = configDirectory();
		const context = codexContext("thread-1");
		const { store, id } = assigned(dir, context, {
			harness: "codex",
			threadId: "thread-1",
			socketPath: join(dir, "x.sock"),
		});
		expect(store.worker(id)).toBeNull();
		expect(await hook("codex", { hook_event_name: "UserPromptSubmit", session_id: "thread-1" })).toEqual({});
		expect(store.get(id).enabled).toBe(false);
		expect(store.head(id)?.phase).toBe("queued");
		expect(store.worker(id)).toBeNull();
		// The disabled receiver is no longer eligible, so later boundaries are quiet and leave it alone.
		const status = store.get(id).status;
		expect(await hook("codex", { hook_event_name: "Stop", session_id: "thread-1" })).toEqual({});
		expect(store.get(id).status).toEqual(status);
	});

	test("a receiver stopped by catch-up keeps its needs_attention reason", async () => {
		const dir = configDirectory();
		const context = codexContext("thread-1");
		const { store, id } = assigned(dir, context, {
			harness: "codex",
			threadId: "thread-1",
			socketPath: join(dir, "x.sock"),
		});
		await hook("codex", { hook_event_name: "UserPromptSubmit", session_id: "thread-1" });
		expect(store.get(id).enabled).toBe(false);
		expect(store.get(id).status).toMatchObject({ state: "needs_attention", code: "missing_credentials" });
	});
});
