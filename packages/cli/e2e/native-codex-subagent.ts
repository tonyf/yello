import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { NativeRpc, nativeGate, RpcThread, startAppServer, until } from "./native-fixture";

if (process.env.YELLO_RUN_NATIVE_E2E !== "1") throw new Error("Set YELLO_RUN_NATIVE_E2E=1 to run this gate.");
const f = await nativeGate("native-codex-subagent", "codex");
const socket = join(f.codexHome, "app-server-control", "app-server-control.sock");
let rpc: NativeRpc | undefined;
let failure: unknown;
let server: ReturnType<typeof startAppServer> | undefined;
try {
	await f.installHooks();
	server = startAppServer(socket, f.cwd, f.env);
	f.assert("app server starts", server.child.pid > 0);
	await until("app server socket is available", () => existsSync(socket));
	rpc = await NativeRpc.connect(socket);
	await f.trustCodexHooks(rpc);
	const { thread } = RpcThread.parse(
		await rpc.request("thread/start", {
			cwd: f.cwd,
			approvalPolicy: "never",
			sandbox: "workspace-write",
			runtimeWorkspaceRoots: [f.cwd, f.configDir],
			developerInstructions: f.instructions,
			config: {
				"sandbox_workspace_write.network_access": true,
				"shell_environment_policy.set": f.codexShellEnvironment,
			},
		}),
	);
	const chatId = f.maximumChat("SubagentStop").chatId;
	const parent = await f.cli(["agent", "use", "fixture/one"], { CODEX_THREAD_ID: thread.id });
	if (!parent.receiver) throw new Error("Assertion failed: parent receiver is missing.");
	await f.cli(["delivery", "disable", "--receiver", parent.receiver.id], { CODEX_THREAD_ID: thread.id });
	await rpc.request("turn/start", {
		threadId: thread.id,
		input: [
			{
				type: "text",
				text: `Create one native subagent for this fixture chat. It must run yello agent use fixture/one, then yello chats claim ${chatId}, then printf '%s' "$CODEX_THREAD_ID", then sleep 15. It must handle and acknowledge delivered events before finishing. Pass these instructions to it: ${f.instructions} Wait for the child to finish. Do not claim its chat yourself.`,
			},
		],
	});
	await until("subagent selects an identity and claims the chat", () =>
		f
			.query<{ context_key: string }>(
				"SELECT r.context_key FROM chat_route c JOIN receiver r ON r.id = c.receiver_id WHERE c.chat_id = ?",
				chatId,
			)
			.some((row) => row.context_key !== `codex:${thread.id}`),
	);
	const child = f.query<{ id: string; context_key: string }>(
		"SELECT r.id, r.context_key FROM chat_route c JOIN receiver r ON r.id = c.receiver_id WHERE c.chat_id = ?",
		chatId,
	)[0];
	const childId = child.context_key.slice(6);
	f.assert(
		"SubagentStart agent_id equals the child's CODEX_THREAD_ID",
		f
			.hooks()
			.some(
				({ input }) =>
					input.hook_event_name === "SubagentStart" &&
					input.agent_id === childId &&
					input.session_id === thread.id,
			),
	);
	f.maximumMessage("SubagentStop");
	f.maximumMessage("SubagentStop");
	await until(
		"both batches are acknowledged by the subagent",
		() => f.query("SELECT batch_id FROM receipt WHERE receiver_id = ? AND via = 'ack'", child.id).length === 2,
	);
	await until("SubagentStop observes a continuation", () =>
		f
			.hooks()
			.filter(({ input }) => input.hook_event_name === "SubagentStop" && input.agent_id === childId)
			.some(({ input }) => input.stop_hook_active),
	);
	f.assert(
		"two queued batches use separate SubagentStop blocks",
		f.query<{ blocks: number }>("SELECT blocks FROM continuation WHERE context_key = ?", child.context_key)[0]
			?.blocks === 2,
	);
	await until("push refusal is persisted", () =>
		f
			.query<{ push_unsupported: number; failure: string | null }>(
				"SELECT push_unsupported, failure FROM receiver WHERE id = ?",
				child.id,
			)
			// The flag is the durable evidence; the diagnostic slot may since have recorded a transient failure.
			.some((row) => row.push_unsupported === 1),
	);
	await until(
		"unsupported worker exits",
		() => !f.query("SELECT pid FROM endpoint_lock WHERE receiver_id = ? AND role = 'worker'", child.id).length,
	);
	const workerLog = join(f.configDir, "delivery", `${child.id}.log`);
	const logModified = statSync(workerLog, { bigint: true }).mtimeNs;
	await f.cli(["agent", "use", "fixture/one"], { CODEX_THREAD_ID: childId });
	await Bun.sleep(2000);
	f.assert(
		"reselecting the unsupported child does not restart its worker",
		!f.query("SELECT pid FROM endpoint_lock WHERE receiver_id = ? AND role = 'worker'", child.id).length,
	);
	f.assert(
		"unsupported child does not recreate its worker log",
		statSync(workerLog, { bigint: true }).mtimeNs === logModified,
	);
	await until(
		"parent finishes its first child task",
		async () =>
			RpcThread.parse(await rpc?.request("thread/read", { threadId: thread.id, includeTurns: false })).thread.status
				?.type === "idle",
	);
	await rpc.request("turn/start", {
		threadId: thread.id,
		input: [
			{
				type: "text",
				text: `Create one new native subagent. It must run yello agent use fixture/one, then yello chats claim ${chatId}, then sleep 15. When its Stop hook supplies a Yello delivery, leave it unacknowledged and finish. Do not reply. Wait for this child to finish. This is the missing receipt test.`,
			},
		],
	});
	await until(
		"second child claims the chat",
		() =>
			f.query<{ receiver_id: string }>("SELECT receiver_id FROM chat_route WHERE chat_id = ?", chatId)[0]
				?.receiver_id !== child.id,
	);
	const held = f.query<{ id: string; context_key: string }>(
		"SELECT r.id, r.context_key FROM chat_route c JOIN receiver r ON r.id = c.receiver_id WHERE c.chat_id = ?",
		chatId,
	)[0];
	f.maximumMessage("SubagentStop");
	await until(
		"second child receives the unacknowledged head",
		() =>
			f.query<{ offers: number }>("SELECT offers FROM inbox WHERE receiver_id = ? AND phase = 'offered'", held.id)[0]
				?.offers === 1,
	);
	await until("unacknowledged continuation lets the child stop", () =>
		f
			.hooks()
			.some(
				({ input }) =>
					input.hook_event_name === "SubagentStop" &&
					input.agent_id === held.context_key.slice(6) &&
					input.stop_hook_active,
			),
	);
	await until(
		"parent completes despite the missing receipt",
		async () =>
			RpcThread.parse(await rpc?.request("thread/read", { threadId: thread.id, includeTurns: false })).thread.status
				?.type === "idle",
	);
	// The transferred head counts as redelivery, so the child may acknowledge it; it must not be blocked twice.
	f.assert(
		"unacknowledged head is not reblocked",
		f.query<{ blocks: number }>("SELECT blocks FROM continuation WHERE context_key = ?", held.context_key)[0]
			?.blocks === 1 &&
			(f.query<{ offers: number }>("SELECT offers FROM inbox WHERE receiver_id = ?", held.id)[0]?.offers ?? 1) === 1,
	);
	await f.assertMaximum("SubagentStop", child.id, f.history);
	f.report.history = await rpc.request("thread/read", { threadId: thread.id, includeTurns: true });
} catch (error) {
	failure = error;
} finally {
	rpc?.close();
	await server?.stop();
	await f.finish(failure);
}
