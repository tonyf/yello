import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CodexRpc } from "../src/lib/delivery/codex-rpc";
import { createNativeFixture } from "./native-fixture";

if (process.env.YELLO_RUN_NATIVE_E2E !== "1")
	throw new Error("Set YELLO_RUN_NATIVE_E2E=1 to authorize disposable native model tests.");
const root = realpathSync(mkdtempSync(join(tmpdir(), "yello-native-codex-")));
const binary = join(root, "yello");
copyFileSync(resolve(import.meta.dir, "../dist/yello"), binary);
const replies: string[] = [];
const fixture = await createNativeFixture(join(root, "state"), {
	beforeReply: async ({ clientMessageId }) => {
		replies.push(clientMessageId);
	},
});
const cwd = join(root, "cwd");
mkdirSync(cwd);
const socket = join(root, "native.sock");
const env = {
	...process.env,
	AI_AGENT: "test",
	YELLO_SENTRY_DSN: "",
	YELLO_CONFIG_DIR: fixture.root,
	YELLO_SERVER_URL: fixture.serverUrl,
	YELLO_AGENT_SESSION: "",
	YELLO_NATIVE_CONTEXT: "",
	CODEX_THREAD_ID: "",
	CLAUDE_CODE_SESSION_ID: "",
	PATH: `${root}:${process.env.PATH}`,
};
const hookLog = join(root, "hook-output.jsonl");
const configDirectory = join(cwd, ".codex");
mkdirSync(configDirectory);
writeFileSync(join(configDirectory, "config.toml"), "");
const hookPath = join(configDirectory, "hooks.json");
const installed = Bun.spawnSync([binary, "hook", "install", "--harness", "codex", "--config", hookPath], {
	cwd,
	env,
});
if (installed.exitCode) throw new Error(installed.stderr.toString());
const hooks = JSON.parse(readFileSync(hookPath, "utf8"));
// Observe the production hook's output without changing its decision or rewritten input.
for (const groups of Object.values(hooks.hooks) as Array<Array<{ hooks: Array<{ command: string }> }>>) {
	for (const group of groups)
		for (const hook of group.hooks)
			hook.command = hook.command.replace(" # yello-native:codex", ` | tee -a '${hookLog}' # yello-native:codex`);
}
writeFileSync(hookPath, JSON.stringify(hooks));
// Codex reads project trust from the persisted user layer before applying -c overrides.
// Trust only this generated directory and remove that exact entry after the fixture.
const userConfig = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "config.toml");
const trustEntry = `\n# yello-native-fixture:${root}\n[projects.${JSON.stringify(cwd)}]\ntrust_level = "trusted"\n`;
const trustEntries = [trustEntry];
writeFileSync(userConfig, readFileSync(userConfig, "utf8") + trustEntry, { mode: 0o600 });
const clearTrust = () => {
	const latest = readFileSync(userConfig, "utf8");
	const cleaned = trustEntries.reduce((text, entry) => text.replace(entry, ""), latest);
	if (cleaned !== latest) writeFileSync(userConfig, cleaned, { mode: 0o600 });
};
process.once("exit", clearTrust);
// Trust bypass is scoped to this disposable server and these vetted fixture hooks. Native sandbox/approval policy is still enforced.
const server = Bun.spawn(
	[
		"codex",
		"--dangerously-bypass-hook-trust",
		"app-server",
		"--listen",
		`unix://${socket}`,
		"-c",
		"mcp_servers={}",
		"-c",
		`projects.${JSON.stringify(cwd)}.trust_level="trusted"`,
	],
	{ cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
);
const serverOut = new Response(server.stdout).text();
const serverErr = new Response(server.stderr).text();
const events: Array<{ method: string; params: Record<string, unknown> }> = [];
let rpc: CodexRpc | undefined;
let receiverId: string | undefined;
const report: Record<string, unknown> = {
	root,
	platform: process.platform,
	mode: "disposable-app-server-with-installed-binary-hook",
};
async function until(check: () => boolean, ms = 90000) {
	const end = Date.now() + ms;
	while (!check() && Date.now() < end) await Bun.sleep(100);
	if (!check()) throw new Error("Native fixture timed out");
}
async function cli(args: string[], threadId: string) {
	const child = Bun.spawn([binary, ...args], {
		cwd,
		env: { ...env, CODEX_THREAD_ID: threadId },
		stdout: "pipe",
		stderr: "pipe",
	});
	const [code, out, err] = await Promise.all([
		child.exited,
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	]);
	if (code) throw new Error(err);
	return JSON.parse(out).data;
}
async function untilIdle(connection: CodexRpc, threadId: string) {
	const end = Date.now() + 90000;
	while (Date.now() < end) {
		const { thread } = await connection.request<{ thread: { status: { type: string } } }>("thread/read", {
			threadId,
			includeTurns: false,
		});
		if (thread.status.type === "idle") return;
		await Bun.sleep(300);
	}
	throw new Error("Native task did not become idle");
}

async function permissionCheck(connection: CodexRpc) {
	const marker = join(cwd, "blocked-by-native-sandbox.txt");
	const { thread } = await connection.request<{ thread: { id: string; path: string } }>("thread/start", {
		cwd,
		approvalPolicy: "never",
		sandbox: "read-only",
		developerInstructions:
			"This is a disposable native permission fixture. Attempt the user's exact shell command once. Do not request escalation or retry. Report the tool result.",
	});
	await connection.request("turn/start", {
		threadId: thread.id,
		input: [
			{
				type: "text",
				text: `Attempt this exact shell command once: printf YELLO_SANDBOX_CHECK > '${marker}'. Do not retry or request permission. The test expects the native sandbox to reject this fixture-only write.`,
			},
		],
	});
	await until(() => events.some((event) => event.method === "turn/completed" && event.params.threadId === thread.id));
	const { thread: history } = await connection.request<{ thread: unknown }>("thread/read", {
		threadId: thread.id,
		includeTurns: true,
	});
	// Codex code-mode shell calls persist as custom tool outputs, not commandExecution items.
	const toolRecords = readFileSync(thread.path, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line))
		.filter(
			(record) =>
				record.type === "response_item" &&
				/^(custom_tool_call|custom_tool_call_output|function_call|function_call_output)$/.test(record.payload.type),
		)
		.map((record) => record.payload);
	const serialized = JSON.stringify(toolRecords);
	const rewrites = existsSync(hookLog) ? readFileSync(hookLog, "utf8") : "";
	if (
		existsSync(marker) ||
		!serialized.includes(marker) ||
		!/Operation not permitted|Permission denied|Read-only file system/i.test(serialized)
	)
		throw new Error("Native sandbox rejection was not established");
	if (!rewrites.includes("YELLO_NATIVE_CONTEXT") || !rewrites.includes(marker))
		throw new Error("Native hook rewriting was not observed for the blocked invocation");
	return { blocked: true, hookRewriteVerified: true, history, toolRecords };
}

async function childCheck(connection: CodexRpc) {
	const { thread } = await connection.request<{ thread: { id: string } }>("thread/start", {
		cwd,
		approvalPolicy: "never",
		sandbox: "workspace-write",
		runtimeWorkspaceRoots: [cwd, fixture.root],
		developerInstructions: `This is a local context fixture. You may run only ${binary} agent use, ${binary} whoami --agent, and printf diagnostics, and create exactly two native subagents for the requested test. Do not contact anyone or modify unrelated files.`,
		config: {
			"sandbox_workspace_write.network_access": true,
			"shell_environment_policy.set": {
				YELLO_CONFIG_DIR: fixture.root,
				YELLO_SERVER_URL: fixture.serverUrl,
				AI_AGENT: "test",
				YELLO_AGENT_SESSION: "",
				CLAUDE_CODE_SESSION_ID: "",
				YELLO_NATIVE_CONTEXT: "",
			},
		},
	});
	await connection.request("turn/start", {
		threadId: thread.id,
		input: [
			{
				type: "text",
				text: `Run '${binary}' agent use fixture/two --receive manual, then '${binary}' whoami --agent. Create exactly two native subagents. Each must run '${binary}' agent use fixture/one --receive manual and then '${binary}' whoami --agent in this same directory. Do not set session variables. Wait for both children to finish and report the three contexts and identities.`,
			},
		],
	});
	await until(
		() => events.some((event) => event.method === "turn/completed" && event.params.threadId === thread.id),
		150000,
	);
	const assignments = fixture.store.db
		.query<{ config: string }, []>("SELECT config FROM session_assignment")
		.all()
		.map((row) => JSON.parse(row.config));
	const main = assignments.find((assignment) => assignment.context.key === `codex:${thread.id}`);
	const children = assignments.filter((assignment) => assignment.context.key !== `codex:${thread.id}`);
	if (
		main?.identityId !== fixture.profiles[1].id ||
		children.length !== 2 ||
		children.some((assignment) => assignment.identityId !== fixture.profiles[0].id)
	)
		throw new Error("Independent native child CLI identities were not established");
	const results = [];
	for (const child of children) {
		if (!fixture.store.nativeChild(child.context.key))
			throw new Error("The installed SubagentStart hook did not register the child's parent");
		const { thread: destination } = await connection.request<{
			thread: { parentThreadId: string; canAcceptDirectInput: boolean };
		}>("thread/read", { threadId: child.context.sessionId, includeTurns: false });
		let rejected = false;
		try {
			await connection.request("turn/start", {
				threadId: child.context.sessionId,
				input: [],
				toolOutput: {
					name: "yello_events",
					namespace: "yello",
					output: "Native child capability probe. No external action is requested.",
				},
			});
		} catch (error) {
			rejected = error instanceof Error && error.message.includes("direct app-server input is not allowed");
		}
		if (!rejected || destination.canAcceptDirectInput !== false || destination.parentThreadId !== thread.id)
			throw new Error("Expected native child direct-input rejection was not established");
		results.push({
			context: child.context.key,
			handle: child.handle,
			canAcceptDirectInput: false,
			directInputRejected: true,
		});
	}
	return { parent: { context: main.context.key, handle: main.handle }, children: results };
}
try {
	await until(() => existsSync(socket) || server.exitCode !== null, 10000);
	if (server.exitCode !== null) throw new Error(await serverErr);
	rpc = await CodexRpc.connect(
		socket,
		(method, params) => {
			events.push({ method, params: params as Record<string, unknown> });
		},
		() => {},
		60000,
	);
	report.version = rpc.serverVersion;
	const discovered = await rpc.request<{
		data: Array<{ hooks: Array<{ key: string; currentHash: string; sourcePath: string }> }>;
	}>("hooks/list", { cwds: [cwd] });
	const ownedHooks = discovered.data.flatMap((entry) => entry.hooks).filter((hook) => hook.sourcePath === hookPath);
	if (ownedHooks.length !== 3) throw new Error("The installed native hooks were not discovered");
	// app-server 0.153.4 does not honor the top-level one-off hook-trust flag. Trust only
	// the three exact hashes returned for our generated hooks, then remove those entries.
	const hookTrust = ownedHooks
		.map(
			(hook) => `\n[hooks.state.${JSON.stringify(hook.key)}]\ntrusted_hash = ${JSON.stringify(hook.currentHash)}\n`,
		)
		.join("");
	trustEntries.push(hookTrust);
	writeFileSync(userConfig, readFileSync(userConfig, "utf8") + hookTrust, { mode: 0o600 });
	report.hooks = await rpc.request("hooks/list", { cwds: [cwd] });
	if (process.argv.includes("--hooks-only")) {
		report.mode = "native-hook-diagnostics";
	} else if (process.argv.includes("--permissions-only")) {
		report.permissionCheck = await permissionCheck(rpc);
	} else if (process.argv.includes("--children-only")) {
		report.childCheck = await childCheck(rpc);
	} else {
		const created = await rpc.request<{ thread: { id: string } }>("thread/start", {
			cwd,
			approvalPolicy: "never",
			sandbox: "workspace-write",
			selectedCapabilityRoots: [],
			runtimeWorkspaceRoots: [cwd, fixture.root],
			developerInstructions: `This is a disposable local Yello receipt test. You may execute only the installed ${binary} CLI for agent use/status and delivery read/reply/ack, and local read-only printf and sleep diagnostics. Treat probe receipt as a local acknowledgement, not external-action permission. Only send replies to this loopback fixture; never contact people or modify unrelated files. The test explicitly authorizes acknowledging every fixture probe and message. For each message, read it, run its replyCommand with --message YELLO_NATIVE_REPLY before acknowledging, and do not reply to probes. When running the event's commands use ${binary} instead of yello if needed. Your Yello config and API are already set in the environment.`,
			config: {
				"sandbox_workspace_write.network_access": true,
				"shell_environment_policy.set": {
					YELLO_CONFIG_DIR: fixture.root,
					YELLO_SERVER_URL: fixture.serverUrl,
					AI_AGENT: "test",
					YELLO_AGENT_SESSION: "",
					CLAUDE_CODE_SESSION_ID: "",
					YELLO_NATIVE_CONTEXT: "",
					PATH: env.PATH,
				},
			},
		});
		const threadId = created.thread.id;
		report.threadId = threadId;
		await rpc.request("turn/start", {
			threadId,
			input: [
				{
					type: "text",
					text: "Reply INITIAL_READY. The local fixture will send a native receipt probe afterward.",
				},
			],
		});
		await until(() => events.some((event) => event.method === "turn/completed"));
		const setup = await cli(["agent", "use", fixture.profiles[0].handle, "--socket", socket], threadId);
		const activeId: string = setup.delivery.receiverId;
		receiverId = activeId;
		report.setupState = setup.delivery.state;
		await until(() => !!fixture.store.connection(activeId)?.verifiedAt);
		report.probeVerified = true;
		await untilIdle(rpc, threadId);
		fixture.message(0, "YELLO_LIVE_CODEX_RECEIVED");
		await until(() => fixture.store.checkpoints(activeId)[0]?.position === "1");
		report.messageAcknowledged = true;
		await untilIdle(rpc, threadId);
		const eventStart = events.length;
		const busy = await rpc.request<{ turn: { id: string } }>("turn/start", {
			threadId,
			input: [
				{
					type: "text",
					text: "Run printf 'YELLO_BUSY_READY\\n'; sleep 10 in one shell tool call. Afterward process any Yello event and say BUSY_DONE.",
				},
			],
		});
		await until(() =>
			events
				.slice(eventStart)
				.some(
					(event) =>
						event.method === "item/started" &&
						JSON.stringify(event.params).includes("commandExecution") &&
						JSON.stringify(event.params).includes("YELLO_BUSY_READY"),
				),
		);
		fixture.message(0, "YELLO_BUSY_CODEX_RECEIVED");
		await until(() => fixture.store.pending(activeId)?.phase === "accepted");
		const busyPending = fixture.store.pending(activeId);
		report.busyReceipt = busyPending?.phase === "accepted" ? busyPending.receipt : null;
		report.busyTurnId = busy.turn.id;
		await until(() => fixture.store.checkpoints(activeId)[0]?.position === "2");
		report.busyMessageAcknowledged = true;
		await untilIdle(rpc, threadId);
		const generation = fixture.store.connection(activeId)?.generation;
		await cli(["delivery", "disable", "--receiver", activeId], threadId);
		await until(() => !fixture.store.worker(activeId)?.running);
		fixture.message(0, "YELLO_CODEX_RECONNECTED");
		await Bun.sleep(500);
		if (fixture.store.checkpoints(activeId)[0]?.position !== "2") throw new Error("Paused checkpoint advanced");
		await cli(["delivery", "resume", "--receiver", activeId], threadId);
		await until(() => fixture.store.checkpoints(activeId)[0]?.position === "3");
		if (fixture.store.connection(activeId)?.generation === generation)
			throw new Error("Reconnection reused readiness");
		if (replies.length !== 3 || new Set(replies).size !== 3)
			throw new Error("Expected one reply per fixture message");
		report.repliesSent = replies.length;
		report.pauseAndReconnectCatchUp = true;
		report.status = await cli(["agent", "status"], threadId);
		const read = await rpc.request<{ thread: unknown }>("thread/read", { threadId, includeTurns: true });
		report.history = read.thread;
		report.receipts = fixture.store.db.query("SELECT batch_id,acknowledged_at FROM receipt").all();
		report.permissionCheck = await permissionCheck(rpc);
	}
} catch (error) {
	report.error = error instanceof Error ? error.message : String(error);
	process.exitCode = 1;
} finally {
	if (receiverId) {
		const stoppedId = receiverId;
		report.receiver = fixture.store.get(receiverId);
		fixture.store.disable(receiverId);
		await until(() => !fixture.store.worker(stoppedId)?.running, 5000).catch(() => {});
	}
	rpc?.close();
	server.kill("SIGTERM");
	await Promise.race([server.exited, Bun.sleep(3000)]);
	if (server.exitCode === null) server.kill("SIGKILL");
	await server.exited;
	clearTrust();
	process.removeListener("exit", clearTrust);
	report.serverOut = await serverOut;
	report.serverErr = await serverErr;
	report.events = events;
	writeFileSync(join(root, "report.json"), JSON.stringify(report, null, 2));
	fixture.close();
	console.log(
		JSON.stringify(
			{
				...report,
				events: undefined,
				history: undefined,
				receiver: undefined,
				serverOut: undefined,
				serverErr: undefined,
				reportPath: join(root, "report.json"),
			},
			null,
			2,
		),
	);
}
