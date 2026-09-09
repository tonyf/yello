import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReceiverView } from "../src/lib/delivery/types";
import { nativeGate, stopNative, until } from "./native-fixture";

if (process.env.YELLO_RUN_NATIVE_E2E !== "1") throw new Error("Set YELLO_RUN_NATIVE_E2E=1 to run this gate.");
const f = await nativeGate("native-claude", "claude");
let failure: unknown;
try {
	const settings = await f.installHooks();
	const hookSessionId = crypto.randomUUID();
	const hookSetup = await f.cli(["agent", "use", "fixture/one"], { CLAUDE_CODE_SESSION_ID: hookSessionId });
	const hookReceiver = hookSetup.receiver;
	if (!hookReceiver) throw new Error("Assertion failed: hook receiver is missing.");
	const promptMaximum = f.maximumMessage("UserPromptSubmit");
	const hooksOnly = f.terminal([
		"claude",
		"--session-id",
		hookSessionId,
		"--setting-sources",
		"",
		"--settings",
		settings,
		"--strict-mcp-config",
		"--mcp-config",
		'{"mcpServers":{}}',
		"--permission-mode",
		"dontAsk",
		"--tools",
		"Bash",
		"--allowedTools",
		"Bash",
		"--append-system-prompt",
		f.instructions,
	]);
	await until("Claude SessionStart runs the installed hook", () =>
		f.hooks().some(({ input }) => input.hook_event_name === "SessionStart" && input.session_id === hookSessionId),
	);
	hooksOnly.terminal.write("Handle the prompt event, then run sleep 15 and finish.\r");
	await until(
		"hooks-only prompt delivery is acknowledged",
		() =>
			f.query(
				"SELECT batch_id FROM receipt WHERE receiver_id = ? AND chat_id = ? AND via = 'ack'",
				hookReceiver.id,
				promptMaximum.chatId,
			).length === 1,
	);
	const stopMaximum = f.maximumMessage("Stop");
	await until(
		"hooks-only Stop delivery is acknowledged",
		() =>
			f.query(
				"SELECT batch_id FROM receipt WHERE receiver_id = ? AND chat_id = ? AND via = 'ack'",
				hookReceiver.id,
				stopMaximum.chatId,
			).length === 1,
	);
	f.assert(
		"hooks-only session has no push connection",
		!f.query("SELECT receiver_id FROM connection WHERE receiver_id = ?", hookReceiver.id).length,
	);
	f.assert(
		"Stop delivery uses a continuation",
		f.query<{ blocks: number }>("SELECT blocks FROM continuation WHERE context_key = ?", `claude:${hookSessionId}`)[0]
			?.blocks === 1,
	);
	await f.assertMaximum("UserPromptSubmit", hookReceiver.id, f.history);
	await f.assertMaximum("Stop", hookReceiver.id, f.history);
	await f.cli(["delivery", "disable", "--receiver", hookReceiver.id], { CLAUDE_CODE_SESSION_ID: hookSessionId });
	await stopNative(hooksOnly.child);

	const sessions: Array<
		ReturnType<typeof f.terminal> & {
			sessionId: string;
			context: { CLAUDE_CODE_SESSION_ID: string };
			receiver: ReceiverView;
		}
	> = [];
	for (let index = 0; index < 2; index++) {
		const sessionId = crypto.randomUUID();
		const context = { CLAUDE_CODE_SESSION_ID: sessionId };
		const setup = await f.cli(["agent", "use", "fixture/one"], context);
		if (!setup.receiver) throw new Error("Assertion failed: channel receiver is missing.");
		const channel = join(f.configDir, "delivery", "claude", `${sessionId}.json`);
		const session = f.terminal([
			"claude",
			"--session-id",
			sessionId,
			"--setting-sources",
			"",
			"--settings",
			settings,
			"--strict-mcp-config",
			"--mcp-config",
			channel,
			"--dangerously-load-development-channels",
			"server:yello",
			"--permission-mode",
			"dontAsk",
			"--tools",
			"Bash",
			"--allowedTools",
			"Bash,mcp__yello__acknowledge_batch,mcp__yello__read_batch",
			"--append-system-prompt",
			f.instructions,
			"--debug-file",
			join(f.root, `${sessionId}.log`),
		]);
		sessions.push({ ...session, sessionId, context, receiver: setup.receiver });
	}
	const [first, second] = sessions;
	await until("policy allows both channels to attach and verify", () =>
		sessions.every(
			({ receiver }) =>
				f.query<{ verified_at: number | null }>(
					"SELECT verified_at FROM connection WHERE receiver_id = ?",
					receiver.id,
				)[0]?.verified_at,
		),
	);
	const processes = Bun.spawnSync(["ps", "-axo", "pid=,ppid=,args="]).stdout.toString().split("\n");
	const channelProcesses = processes.flatMap((line) => {
		const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
		return match?.[3].includes(f.binary) && match[3].includes("hook channel")
			? [{ pid: Number(match[1]), parent: Number(match[2]) }]
			: [];
	});
	for (const session of sessions) {
		const observed = f.hooks().filter(({ input }) => input.session_id === session.sessionId);
		f.assert(
			"CLAUDE_PID is present in hooks and equals the channel parent",
			observed.length > 0 &&
				observed.every((hook) => Number(hook.claudePid) === session.child.pid) &&
				channelProcesses.some((channel) => channel.parent === session.child.pid),
		);
	}
	await f.cli(["chats", "default"], first.context);
	const maximumChat = f.maximumChat("native").chatId;
	await f.cli(["chats", "claim", maximumChat], second.context);
	const firstReceipts = f.query("SELECT batch_id FROM receipt WHERE receiver_id = ?", first.receiver.id).length;
	const secondReceipts = f.query("SELECT batch_id FROM receipt WHERE receiver_id = ?", second.receiver.id).length;
	f.maximumMessage();
	await until(
		"routed maximum channel envelope reaches the second session",
		() =>
			f.query("SELECT batch_id FROM receipt WHERE receiver_id = ?", second.receiver.id).length ===
			secondReceipts + 1,
	);
	f.assert(
		"explicit route prevents delivery to the default session",
		f.query("SELECT batch_id FROM receipt WHERE receiver_id = ?", first.receiver.id).length === firstReceipts,
	);
	await f.assertMaximum("native", second.receiver.id, f.history);
	await f.cli(["chats", "release", maximumChat], second.context);
	const returnedReceipts = f.query("SELECT batch_id FROM receipt WHERE receiver_id = ?", first.receiver.id).length;
	f.maximumMessage("native");
	await until(
		"released chat returns to the first session",
		() =>
			f.query("SELECT batch_id FROM receipt WHERE receiver_id = ?", first.receiver.id).length ===
			returnedReceipts + 1,
	);
	const oldChannel = channelProcesses.find((channel) => channel.parent === first.child.pid);
	if (!oldChannel) throw new Error("Assertion failed: old channel process is missing.");
	const oldBinding = f.query<{ binding_revision: number }>(
		"SELECT binding_revision FROM claude_binding WHERE pid = ?",
		first.child.pid,
	)[0];
	first.terminal.write("/clear\r");
	await until("clear registers a new session on the same Claude process", () =>
		f
			.query<{ context_key: string; binding_revision: number }>(
				"SELECT context_key, binding_revision FROM claude_binding WHERE pid = ?",
				first.child.pid,
			)
			.some(
				(row) =>
					row.context_key !== `claude:${first.sessionId}` && row.binding_revision > oldBinding.binding_revision,
			),
	);
	const binding = f.query<{ context_key: string }>(
		"SELECT context_key FROM claude_binding WHERE pid = ?",
		first.child.pid,
	)[0];
	const oldAlive = Bun.spawnSync(["ps", "-p", String(oldChannel.pid), "-o", "ppid="]);
	f.assert(
		"old MCP process remains alive after clear",
		oldAlive.exitCode === 0 && Number(oldAlive.stdout.toString().trim()) === first.child.pid,
	);
	const newContext = { CLAUDE_CODE_SESSION_ID: binding.context_key.slice(7) };
	const fresh = await f.cli(["agent", "use", "fixture/two"], newContext);
	if (!fresh.receiver) throw new Error("Assertion failed: rebound receiver is missing.");
	const freshReceiver = fresh.receiver;
	const beforeOld = f.query("SELECT batch_id FROM receipt WHERE receiver_id = ?", first.receiver.id).length;
	const oldRequestStart = f.requests.length;
	f.message(0, "OLD_IDENTITY_MUST_NOT_DELIVER");
	f.message(1, "NEW_IDENTITY_DELIVERS");
	await until(
		"old channel serves the new binding",
		() =>
			f.query("SELECT batch_id FROM receipt WHERE receiver_id = ? AND via = 'ack'", freshReceiver.id).length === 1,
	);
	f.assert(
		"clear prevents delivery from the old identity",
		f.query("SELECT batch_id FROM receipt WHERE receiver_id = ?", first.receiver.id).length === beforeOld &&
			!f.requests
				.slice(oldRequestStart)
				.some(
					(request) =>
						request.runtimeId === f.profiles[0].agentAuthId &&
						request.method === "GET" &&
						request.path.includes("/messages"),
				),
	);
	f.assert("new receiver belongs to the new identity", fresh.assignment?.identityId === f.profiles[1].id);
	f.report.output = { hooks: hooksOnly.output(), first: first.output(), second: second.output() };
	f.report.debug = sessions.map(({ sessionId }) => {
		const path = join(f.root, `${sessionId}.log`);
		return existsSync(path) ? readFileSync(path, "utf8") : "";
	});
} catch (error) {
	failure = error;
} finally {
	await f.finish(failure);
}
