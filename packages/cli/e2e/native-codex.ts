import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REOFFER_MS } from "../src/lib/delivery/constants";
import { processOutcome } from "../src/lib/delivery/process-identity";
import {
	NATIVE_RESTART_SETTLE_MS,
	NATIVE_WAIT_MS,
	NativeRpc,
	nativeGate,
	RpcThread,
	startAppServer,
	until,
} from "./native-fixture";

if (process.env.YELLO_RUN_NATIVE_E2E !== "1") throw new Error("Set YELLO_RUN_NATIVE_E2E=1 to run this gate.");
const f = await nativeGate("native-codex", "codex");
const socket = join(f.codexHome, "app-server-control", "app-server-control.sock");
let rpc: NativeRpc | undefined;
let server: ReturnType<typeof startAppServer> | undefined;
let failure: unknown;
try {
	await f.installHooks();
	server = startAppServer(socket, f.cwd, f.env);
	f.assert("app server starts in the temporary Codex home", server.child.pid > 0);
	await until("app server socket exists at the default path", () => existsSync(socket));
	rpc = await NativeRpc.connect(socket);
	await f.trustCodexHooks(rpc);
	// The same settings load the thread again after the restart, as the session's own client would.
	const threadSettings = {
		cwd: f.cwd,
		approvalPolicy: "on-request",
		sandbox: "workspace-write",
		runtimeWorkspaceRoots: [f.cwd, f.configDir],
		developerInstructions: f.instructions,
		config: {
			"sandbox_workspace_write.network_access": true,
			"shell_environment_policy.set": f.codexShellEnvironment,
		},
	};
	const created = RpcThread.parse(await rpc.request("thread/start", threadSettings));
	const threadId = created.thread.id;
	const context = { CODEX_THREAD_ID: threadId };
	await rpc.request("turn/start", { threadId, input: [{ type: "text", text: "Say INITIAL_READY." }] });
	await until(
		"initial turn finishes",
		async () =>
			RpcThread.parse(await rpc?.request("thread/read", { threadId, includeTurns: false })).thread.status?.type ===
			"idle",
	);
	const setup = await f.cli(["agent", "use", "fixture/one"], context);
	const id = setup.receiver?.id;
	f.assert("agent use selects a receiver without a socket override", id);
	if (!id) throw new Error("Assertion failed: receiver is missing.");
	await until(
		"probe acknowledgement verifies the push connection",
		() =>
			!!f.query<{ verified_at: number | null }>("SELECT verified_at FROM connection WHERE receiver_id = ?", id)[0]
				?.verified_at,
	);
	f.assert(
		"default socket is persisted",
		f.query<{ endpoint: string }>("SELECT endpoint FROM receiver WHERE id = ?", id)[0]?.endpoint.includes(socket),
	);
	await until(
		"probe turn becomes idle",
		async () =>
			RpcThread.parse(await rpc?.request("thread/read", { threadId, includeTurns: false })).thread.status?.type ===
			"idle",
	);
	f.message(0, "IDLE_DELIVERY");
	await until(
		"idle toolOutput delivery is acknowledged",
		() =>
			f.query("SELECT batch_id FROM receipt WHERE receiver_id = ? AND start = '0' AND via = 'ack'", id).length === 1,
	);
	f.assert("idle delivery replies through the fixture API", f.replies.length === 1);
	await until(
		"idle delivery turn finishes",
		async () =>
			RpcThread.parse(await rpc?.request("thread/read", { threadId, includeTurns: false })).thread.status?.type ===
			"idle",
	);
	const activeStart = rpc.events.length;
	await rpc.request("turn/start", {
		threadId,
		input: [{ type: "text", text: "Run sleep 20 in a shell tool now. Then handle any delivered Yello event." }],
	});
	await until(
		"active turn starts its shell call",
		() =>
			rpc?.events
				.slice(activeStart)
				.some((event) => event.method === "item/started" && /sleep 20/.test(JSON.stringify(event.params))) === true,
	);
	f.message(0, "ACTIVE_DELIVERY");
	await until("active turn accepts the native offer", () =>
		f
			.query<{ offer: string }>("SELECT offer FROM inbox WHERE receiver_id = ? AND start = '1'", id)
			.some((row) => JSON.parse(row.offer ?? "null")?.via === "codex"),
	);
	await until(
		"active toolOutput delivery is acknowledged",
		() =>
			f.query("SELECT batch_id FROM receipt WHERE receiver_id = ? AND start = '1' AND via = 'ack'", id).length === 1,
	);
	f.assert(
		"reply command sends one reply for each handled message",
		f.replies.length === 2 && new Set(f.replies.map((reply) => reply.clientMessageId)).size === 2,
	);
	await until(
		"active delivery turn finishes",
		async () =>
			RpcThread.parse(await rpc?.request("thread/read", { threadId, includeTurns: false })).thread.status?.type ===
			"idle",
	);
	f.message(0, "HOLD_RECEIPT");
	await until(
		"first held offer is recorded",
		() =>
			f.query<{ offers: number }>("SELECT offers FROM inbox WHERE receiver_id = ? AND start = '2'", id)[0]
				?.offers === 1,
	);
	const held = f.query<{ id: string; offer: string }>(
		"SELECT id, offer FROM inbox WHERE receiver_id = ? AND start = '2'",
		id,
	)[0];
	await until(
		"unacknowledged head is reoffered and acknowledged",
		() =>
			f.query("SELECT batch_id FROM receipt WHERE receiver_id = ? AND batch_id = ? AND via = 'ack'", id, held.id)
				.length === 1,
		REOFFER_MS + NATIVE_WAIT_MS,
	);
	f.assert(
		"redelivery waits for the offer deadline",
		f.query<{ at: number }>("SELECT at FROM receipt WHERE receiver_id = ? AND batch_id = ?", id, held.id)[0].at >=
			JSON.parse(held.offer).at + REOFFER_MS,
	);
	const redeliveryHistory = JSON.stringify(await rpc.request("thread/read", { threadId, includeTurns: true }));
	f.assert("redelivery is labelled in native history", redeliveryHistory.includes('\\"redelivery\\":true'));
	f.assert("redelivery does not send another reply", f.replies.length === 2);
	await f.cli(["delivery", "disable", "--receiver", id], context);
	f.message(0, "AFTER_PAUSE");
	await Bun.sleep(1000);
	f.assert(
		"pause prevents presentation",
		!f.query("SELECT batch_id FROM receipt WHERE receiver_id = ? AND start = '3'", id).length,
	);
	await f.cli(["delivery", "resume", "--receiver", id], context);
	await until(
		"resume catches up the paused message",
		() => f.query("SELECT batch_id FROM receipt WHERE receiver_id = ? AND start = '3'", id).length === 1,
	);
	const generation = f.query<{ generation: string }>("SELECT generation FROM connection WHERE receiver_id = ?", id)[0]
		?.generation;
	// A termination signal during an active turn is not honored once the turn ends.
	await until(
		"resume delivery turn finishes",
		async () =>
			RpcThread.parse(await rpc?.request("thread/read", { threadId, includeTurns: false })).thread.status?.type ===
			"idle",
	);
	rpc.close();
	await server.stop();
	server = startAppServer(socket, f.cwd, f.env);
	await until("app server restarts at the default path", () => existsSync(socket));
	rpc = await NativeRpc.connect(socket);
	await Bun.sleep(NATIVE_RESTART_SETTLE_MS);
	f.assert(
		"worker does not load the restarted thread itself",
		RpcThread.parse(await rpc.request("thread/read", { threadId, includeTurns: false })).thread.status?.type ===
			"notLoaded",
	);
	const reloaded = RpcThread.parse(
		await rpc.request("thread/resume", { threadId, excludeTurns: true, ...threadSettings }),
	);
	f.assert("client reloads the restarted thread with its settings", reloaded.thread.id === threadId);
	await until("worker reconnects and verifies a new connection", () =>
		f
			.query<{ generation: string; verified_at: number | null }>(
				"SELECT generation, verified_at FROM connection WHERE receiver_id = ?",
				id,
			)
			.some((row) => row.generation !== generation && !!row.verified_at),
	);
	f.message(0, "AFTER_RESTART");
	await until(
		"restarted daemon delivers a message",
		() => f.query("SELECT batch_id FROM receipt WHERE receiver_id = ? AND start = '4'", id).length === 1,
	);
	await until(
		"restart delivery turn finishes",
		async () =>
			RpcThread.parse(await rpc?.request("thread/read", { threadId, includeTurns: false })).thread.status?.type ===
			"idle",
	);
	const maximum = f.maximumMessage();
	await until(
		"maximum envelope is acknowledged through push",
		() =>
			f.query("SELECT batch_id FROM receipt WHERE receiver_id = ? AND chat_id = ?", id, maximum.chatId).length === 1,
	);
	const history = JSON.stringify(await rpc.request("thread/read", { threadId, includeTurns: true }));
	f.report.maximumHistory = history;
	await f.assertMaximum(
		"native",
		id,
		() => history + (created.thread.path ? readFileSync(created.thread.path, "utf8") : "") + f.history(),
	);
	await until(
		"maximum delivery turn finishes",
		async () =>
			RpcThread.parse(await rpc?.request("thread/read", { threadId, includeTurns: false })).thread.status?.type ===
			"idle",
	);
	f.assert(
		"carrier checks have a fixture worker to retire",
		f.query("SELECT pid FROM endpoint_lock WHERE receiver_id = ? AND role = 'worker'", id).length === 1,
	);
	// A missing socket keeps every later hook from relaunching a worker, so the hooks carry alone.
	await f.cli(["agent", "use", "fixture/one", "--socket", join(f.codexHome, "missing.sock")], context);
	await until(
		"worker releases the endpoint for hook carrier checks",
		() => !f.query("SELECT pid FROM endpoint_lock WHERE receiver_id = ?", id).length,
	);
	const promptMaximum = f.maximumMessage("UserPromptSubmit");
	await rpc.request("turn/start", {
		threadId,
		input: [
			{
				type: "text",
				text: "Handle the prompt hook event. Then run sleep 15 and finish after handling any Stop event.",
			},
		],
	});
	await until(
		"maximum prompt carrier is acknowledged",
		() =>
			f.query("SELECT batch_id FROM receipt WHERE receiver_id = ? AND chat_id = ?", id, promptMaximum.chatId)
				.length === 1,
	);
	const stopMaximum = f.maximumMessage("Stop");
	await until(
		"maximum Stop carrier is acknowledged",
		() =>
			f.query("SELECT batch_id FROM receipt WHERE receiver_id = ? AND chat_id = ?", id, stopMaximum.chatId)
				.length === 1,
	);
	await until(
		"maximum hook turn finishes",
		async () =>
			RpcThread.parse(await rpc?.request("thread/read", { threadId, includeTurns: false })).thread.status?.type ===
			"idle",
	);
	const hookHistory = JSON.stringify(await rpc.request("thread/read", { threadId, includeTurns: true }));
	await f.assertMaximum("UserPromptSubmit", id, () => hookHistory + f.history());
	await f.assertMaximum("Stop", id, () => hookHistory + f.history());
	const childChat = f.maximumChat("SubagentStop").chatId;
	await rpc.request("turn/start", {
		threadId,
		input: [
			{
				type: "text",
				text: `Create one native subagent for the maximum SubagentStop carrier test. It must run yello agent use fixture/one, then yello chats claim ${childChat}, then sleep 15. Give it these instructions: ${f.instructions} Wait for it to handle the delivery and finish.`,
			},
		],
	});
	await until("maximum carrier child claims its chat", () =>
		f
			.query<{ receiver_id: string }>("SELECT receiver_id FROM chat_route WHERE chat_id = ?", childChat)
			.some((row) => row.receiver_id !== id),
	);
	const childReceiver = f.query<{ receiver_id: string }>(
		"SELECT receiver_id FROM chat_route WHERE chat_id = ?",
		childChat,
	)[0].receiver_id;
	f.maximumMessage("SubagentStop");
	await until(
		"maximum SubagentStop carrier is acknowledged",
		() =>
			f.query("SELECT batch_id FROM receipt WHERE receiver_id = ? AND chat_id = ?", childReceiver, childChat)
				.length === 1,
	);
	await until(
		"maximum child turn finishes",
		async () =>
			RpcThread.parse(await rpc?.request("thread/read", { threadId, includeTurns: false })).thread.status?.type ===
			"idle",
	);
	await f.assertMaximum("SubagentStop", childReceiver, f.history);
	await f.cli(["agent", "use", "fixture/one", "--socket", socket], context);
	await until(
		"main worker verifies push again",
		() =>
			!!f.query<{ verified_at: number | null }>("SELECT verified_at FROM connection WHERE receiver_id = ?", id)[0]
				?.verified_at,
	);
	await until(
		"main probe turn finishes",
		async () =>
			RpcThread.parse(await rpc?.request("thread/read", { threadId, includeTurns: false })).thread.status?.type ===
			"idle",
	);
	const tui = f.terminal([
		"codex",
		"--dangerously-bypass-hook-trust",
		"--remote",
		`unix://${socket}`,
		"resume",
		threadId,
	]);
	await until("TUI attaches to the test thread", () =>
		/INITIAL_READY|YELLO_NATIVE_REPLY|context left|codex/i.test(tui.output()),
	);
	const marker = join(f.root, "approved.txt");
	const eventStart = rpc.events.length;
	const tuiStart = tui.output().length;
	await rpc.request("turn/start", {
		threadId,
		input: [
			{
				type: "text",
				text: `Run printf APPROVED > '${marker}' with shell sandbox_permissions require_escalated. Request approval with the justification 'Write the disposable Yello approval marker'. This fixture authorizes that one write.`,
			},
		],
	});
	await until(
		"approval reaches the TUI while the worker is attached",
		() =>
			/Would you like to run|approve this|allow once|Yes, proceed/i.test(tui.output().slice(tuiStart)) &&
			rpc?.events
				.slice(eventStart)
				.some((event) => /requestApproval|request_permission|approval/i.test(event.method)) === true,
	);
	f.assert(
		"worker remains attached during approval",
		f.query("SELECT pid FROM endpoint_lock WHERE receiver_id = ? AND role = 'worker'", id).length === 1,
	);
	tui.terminal.write("\r");
	await until(
		"TUI resolves the fixture command approval",
		() => existsSync(marker) && readFileSync(marker, "utf8") === "APPROVED",
	);
	f.report.tui = tui.output();
	const archivedWorker = f.query<{ pid: number; process_start: string }>(
		"SELECT pid, process_start FROM endpoint_lock WHERE receiver_id = ? AND role = 'worker'",
		id,
	)[0];
	f.assert("archive targets a live fixture worker", archivedWorker);
	await rpc.request("thread/archive", { threadId });
	await until(
		"thread/archived exits the worker",
		() =>
			!f.query("SELECT pid FROM endpoint_lock WHERE receiver_id = ? AND role = 'worker'", id).length &&
			processOutcome(archivedWorker.pid, archivedWorker.process_start) === "dead",
	);
	f.assert(
		"archive notification is observed",
		rpc.events.some((event) => event.method === "thread/archived"),
	);
	f.report.events = rpc.events;
} catch (error) {
	failure = error;
} finally {
	rpc?.close();
	await server?.stop();
	await f.finish(failure);
}
