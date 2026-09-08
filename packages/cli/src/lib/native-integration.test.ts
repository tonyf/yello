import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeliveryBatch, DeliveryStreamEvent } from "@yellobook/server/delivery-protocol";
import { MAX_OFFERS, REOFFER_MS } from "./delivery/constants";
import { DeliveryDatabase, databasePath } from "./delivery/database";
import type { Endpoint } from "./delivery/types";
import { CLAUDE_STAMP_RULE, contextHook, hooksInstalled, installNative, nativeHook } from "./native-integration";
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
	hookSpecificOutput?: {
		hookEventName?: string;
		additionalContext?: string;
		updatedInput?: Record<string, unknown> & { command?: string };
	};
	decision?: string;
	reason?: string;
};
const hook = async (harness: "codex" | "claude", input: Parameters<typeof nativeHook>[1]) =>
	(await nativeHook(harness, input)) as HookResult;
const stamp = (harness: "codex" | "claude", input: Parameters<typeof contextHook>[1]) =>
	contextHook(harness, input) as HookResult;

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
	test("Codex install writes one owned handler for each documented event and no permissions", () => {
		const path = join(directory(), "hooks.json");
		const result = installNative("codex", path);
		expect(result).toMatchObject({ harness: "codex", configPath: path, state: "installed" });
		expect(result.events).toEqual(["SessionStart", "SubagentStart", "UserPromptSubmit", "Stop"]);
		const config = readConfig(path);
		expect(Object.keys(config.hooks).sort()).toEqual(["SessionStart", "Stop", "SubagentStart", "UserPromptSubmit"]);
		for (const event of result.events) {
			expect(config.hooks[event]).toHaveLength(1);
			const [group] = config.hooks[event];
			expect(group).not.toHaveProperty("matcher");
			expect(group.hooks).toHaveLength(1);
			const [handler] = group.hooks;
			expect(handler).toMatchObject({ type: "command", timeout: 10 });
			expect(handler.command.startsWith("exec ")).toBe(true);
			expect(handler.command.endsWith(" # yello-native:codex")).toBe(true);
			expect(handler.command).toContain("'hook' 'run' '--harness' 'codex'");
		}
		expect(config.hooks.PreToolUse).toBeUndefined();
		expect(config.permissions).toBeUndefined();
		expect(statSync(path).mode & 0o777).toBe(0o600);
	});

	test("Claude install adds PreToolUse with a Bash matcher and the stamp permission rule", () => {
		const path = join(directory(), "settings.json");
		const result = installNative("claude", path);
		expect(result.events).toEqual(["SessionStart", "SubagentStart", "PreToolUse", "UserPromptSubmit", "Stop"]);
		const config = readConfig(path);
		expect(Object.keys(config.hooks).sort()).toEqual([
			"PreToolUse",
			"SessionStart",
			"Stop",
			"SubagentStart",
			"UserPromptSubmit",
		]);
		expect(config.hooks.PreToolUse).toEqual([
			{ matcher: "Bash", hooks: [expect.objectContaining({ type: "command", timeout: 10 })] },
		]);
		expect(config.hooks.PreToolUse[0].hooks[0].command).toContain("'--harness' 'claude'");
		expect(config.hooks.PreToolUse[0].hooks[0].command.endsWith(" # yello-native:claude")).toBe(true);
		for (const event of ["SessionStart", "SubagentStart", "UserPromptSubmit", "Stop"])
			expect(config.hooks[event][0]).not.toHaveProperty("matcher");
		expect(config.permissions).toEqual({ allow: [CLAUDE_STAMP_RULE] });
		expect(CLAUDE_STAMP_RULE).toBe("Bash(export YELLO_NATIVE_CONTEXT=*)");
	});

	test("reinstalling is idempotent: no duplicate handlers or permission rules", () => {
		const path = join(directory(), "settings.json");
		installNative("claude", path);
		const first = readFileSync(path, "utf8");
		installNative("claude", path);
		installNative("claude", path);
		expect(readFileSync(path, "utf8")).toBe(first);
		const config = readConfig(path);
		for (const groups of Object.values(ownedGroups(config, "claude"))) expect(groups).toHaveLength(1);
		expect(config.permissions.allow.filter((rule: string) => rule === CLAUDE_STAMP_RULE)).toHaveLength(1);
	});

	test("preserves unrelated hooks, matchers, permissions, and top-level settings", () => {
		const path = join(directory(), "settings.json");
		const keep = { type: "command", command: "echo keep-me", timeout: 2 };
		const stale = { type: "command", command: "exec /old/yello hook run # yello-native:claude" };
		writeFileSync(
			path,
			JSON.stringify({
				model: "opus",
				permissions: { allow: ["Bash(ls *)", CLAUDE_STAMP_RULE], deny: ["Bash(rm *)"] },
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
		expect(config.permissions).toEqual({ allow: ["Bash(ls *)", CLAUDE_STAMP_RULE], deny: ["Bash(rm *)"] });
		expect(config.hooks.Notification).toEqual([{ hooks: [keep] }]);
		// The unrelated Bash handler stays in its original group; the stale owned handlers are gone.
		expect(config.hooks.PreToolUse[0]).toEqual({ matcher: "Bash", hooks: [keep] });
		expect(config.hooks.PreToolUse).toHaveLength(2);
		expect(config.hooks.PreToolUse[1].matcher).toBe("Bash");
		expect(config.hooks.Stop[0]).toEqual({ hooks: [keep] });
		expect(config.hooks.Stop).toHaveLength(2);
		const commands = JSON.stringify(config.hooks);
		expect(commands).not.toContain("/old/yello");
		expect(commands.split("# yello-native:claude").length - 1).toBe(5);
	});

	test("Codex install never touches permissions, and both harnesses can share one file", () => {
		const path = join(directory(), "hooks.json");
		writeFileSync(path, JSON.stringify({ permissions: { allow: ["Bash(ls *)"] } }));
		installNative("codex", path);
		expect(readConfig(path).permissions).toEqual({ allow: ["Bash(ls *)"] });
		installNative("claude", path);
		installNative("codex", path);
		const config = readConfig(path);
		expect(Object.keys(ownedGroups(config, "codex")).sort()).toEqual([
			"SessionStart",
			"Stop",
			"SubagentStart",
			"UserPromptSubmit",
		]);
		expect(Object.keys(ownedGroups(config, "claude")).sort()).toEqual([
			"PreToolUse",
			"SessionStart",
			"Stop",
			"SubagentStart",
			"UserPromptSubmit",
		]);
		expect(config.hooks.Stop).toHaveLength(2);
		expect(config.permissions.allow).toEqual(["Bash(ls *)", CLAUDE_STAMP_RULE]);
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

describe("contextHook", () => {
	const bash = (extra: Record<string, unknown>) => ({
		hook_event_name: "PreToolUse",
		session_id: "session-1",
		tool_name: "Bash",
		tool_input: { command: "echo hi", description: "say hi", timeout: 4000 },
		...extra,
	});

	test("stamps Claude subagent Bash commands with exactly one export line and no permission decision", () => {
		const result = stamp("claude", bash({ agent_id: "child-1" }));
		expect(result).toEqual({
			hookSpecificOutput: {
				hookEventName: "PreToolUse",
				updatedInput: {
					command: "export YELLO_NATIVE_CONTEXT='claude:session-1:agent:child-1'\necho hi",
					description: "say hi",
					timeout: 4000,
				},
			},
		});
		expect(JSON.stringify(result)).not.toContain("permissionDecision");
		const command = result.hookSpecificOutput?.updatedInput?.command ?? "";
		expect(command.split("\n").filter((line) => line.startsWith("export YELLO_NATIVE_CONTEXT="))).toHaveLength(1);
		expect(command.split("\n")[0]).toMatch(/^export YELLO_NATIVE_CONTEXT='[^']*'$/);
	});

	test("the stamped command runs in a real shell with quoting, cwd, and exit status intact", async () => {
		const root = directory();
		const result = stamp(
			"claude",
			bash({
				agent_id: "child",
				tool_input: {
					command:
						'printf \'%s\\n\' "$YELLO_NATIVE_CONTEXT"; sh -c \'printf "%s\\n" "$YELLO_NATIVE_CONTEXT"\'; pwd; exit 7',
				},
			}),
		);
		const command = result.hookSpecificOutput?.updatedInput?.command;
		if (!command) throw new Error("Expected a stamped command");
		const child = Bun.spawn(["/bin/sh", "-c", command], {
			cwd: root,
			env: { ...process.env, CLAUDE_CODE_SESSION_ID: "session-1", YELLO_AGENT_SESSION: "old" },
			stdout: "pipe",
		});
		expect(await child.exited).toBe(7);
		expect(await new Response(child.stdout).text()).toBe(
			`claude:session-1:agent:child\nclaude:session-1:agent:child\n${realpathSync(root)}\n`,
		);
	});

	test("main-agent Claude commands, Codex commands, and non-Bash tools pass through untouched", () => {
		expect(stamp("claude", bash({}))).toEqual({});
		expect(stamp("claude", bash({ agent_id: "" }))).toEqual({});
		expect(stamp("codex", bash({ agent_id: "child-1" }))).toEqual({});
		expect(stamp("claude", bash({ agent_id: "child-1", tool_name: "Write" }))).toEqual({});
		expect(stamp("claude", bash({ agent_id: "child-1", hook_event_name: "PostToolUse" }))).toEqual({});
	});

	test("rejects a stamped call without a command or with unsafe IDs", () => {
		expect(() => stamp("claude", bash({ agent_id: "child-1", tool_input: {} }))).toThrow("missing its command");
		expect(() => stamp("claude", bash({ agent_id: "bad id" }))).toThrow("valid native session or agent ID");
		expect(() => stamp("claude", bash({ agent_id: "child", session_id: "x'y" }))).toThrow(
			"valid native session or agent ID",
		);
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

	test("SubagentStart registers a native child that is unassigned and cannot receive automatically", async () => {
		const dir = configDirectory();
		const result = await hook("codex", {
			hook_event_name: "SubagentStart",
			session_id: "parent-thread",
			agent_id: "child-thread",
		});
		const text = result.hookSpecificOutput?.additionalContext ?? "";
		expect(text).toContain("Yello context codex:child-thread is a native child and is unassigned");
		expect(text).toContain("--receive manual");
		const sessions = new SessionStore(DeliveryDatabase.open(databasePath()));
		cleanups.push(() => sessions.close());
		expect(sessions.isNativeChild("codex:child-thread")).toBe(true);
		expect(sessions.isNativeChild("codex:parent-thread")).toBe(false);
		expect(() =>
			sessions.select({
				context: codexContext("child-thread"),
				serverUrl,
				identityId,
				runtimeId,
				handle: "owner/agent",
				endpoint: { harness: "codex", threadId: "child-thread", socketPath: join(dir, "x.sock") },
			}),
		).toThrow("no native delivery target");
		expect(
			sessions.select({
				context: codexContext("child-thread"),
				serverUrl,
				identityId,
				runtimeId,
				handle: "owner/agent",
				preference: "manual",
			}).assignment.preference,
		).toBe("manual");
	});

	test("Claude SubagentStart registers the agent context as a child of the main session", async () => {
		configDirectory();
		const result = await hook("claude", {
			hook_event_name: "SubagentStart",
			session_id: "session-1",
			agent_id: "agent-1",
		});
		expect(result.hookSpecificOutput?.additionalContext).toContain(
			"claude:session-1:agent:agent-1 is a native child",
		);
		const sessions = new SessionStore(DeliveryDatabase.open(databasePath()));
		cleanups.push(() => sessions.close());
		expect(sessions.isNativeChild("claude:session-1:agent:agent-1")).toBe(true);
		expect(sessions.isNativeChild("claude:session-1:main")).toBe(false);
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

	test("unknown events return an empty response and PreToolUse routes to the context hook", async () => {
		configDirectory();
		expect(await hook("codex", { hook_event_name: "Notification", session_id: "t" })).toEqual({});
		expect(await hook("claude", { hook_event_name: "PostToolUse", session_id: "s", agent_id: "a" })).toEqual({});
		expect(await hook("claude", {})).toEqual({});
		const stamped = await hook("claude", {
			hook_event_name: "PreToolUse",
			session_id: "s",
			agent_id: "a",
			tool_name: "Bash",
			tool_input: { command: "true" },
		});
		expect(stamped.hookSpecificOutput?.updatedInput?.command).toBe(
			"export YELLO_NATIVE_CONTEXT='claude:s:agent:a'\ntrue",
		);
	});

	test("rejects hook input without a safe session ID", async () => {
		configDirectory();
		await expect(hook("codex", { hook_event_name: "SessionStart" })).rejects.toThrow(
			"valid native session or agent ID",
		);
		await expect(hook("codex", { hook_event_name: "Stop", session_id: "bad id" })).rejects.toThrow(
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
		// After the model acknowledges, the next queued event is offered even with stop_hook_active.
		expect(store.acknowledge(id, head.id, NOW)).toBe(true);
		const next = await hook("codex", {
			hook_event_name: "Stop",
			session_id: "thread-1",
			stop_hook_active: true,
		});
		expect(next.decision).toBe("block");
		expect(JSON.parse((next.reason ?? "").slice((next.reason ?? "").indexOf("\n") + 1))).toMatchObject({
			start: "1",
			end: "2",
		});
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
