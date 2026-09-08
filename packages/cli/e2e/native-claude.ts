import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { createNativeFixture } from "./native-fixture";

if (process.env.YELLO_RUN_NATIVE_E2E !== "1")
	throw new Error("Set YELLO_RUN_NATIVE_E2E=1 to authorize disposable native model tests.");
const root = mkdtempSync(join(tmpdir(), "yello-native-claude-"));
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
	CLAUDECODE: "",
};
async function cli(args: string[], extra: Record<string, string> = {}) {
	const child = Bun.spawn([binary, ...args], { cwd, env: { ...env, ...extra }, stdout: "pipe", stderr: "pipe" });
	const [code, out, err] = await Promise.all([
		child.exited,
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	]);
	if (code) throw new Error(err);
	return JSON.parse(out).data;
}
const settingsPath = join(root, "settings.json");
await cli(["hook", "install", "--harness", "claude", "--config", settingsPath]);
const version = Bun.spawnSync(["claude", "--version"]).stdout.toString().trim();
const report: Record<string, unknown> = {
	version,
	platform: process.platform,
	root,
};
function context(sessionId: string) {
	return { CLAUDE_CODE_SESSION_ID: sessionId, YELLO_NATIVE_CONTEXT: `claude:${sessionId}:main` };
}
async function launchSession(sessionId = crypto.randomUUID(), resume = false) {
	const setup = await cli(["agent", "use", fixture.profiles[0].handle], context(sessionId));
	const args = [
		"claude",
		...(resume ? ["--resume", sessionId] : ["--session-id", sessionId]),
		"--setting-sources",
		"",
		"--settings",
		settingsPath,
		"--strict-mcp-config",
		"--mcp-config",
		setup.delivery.configPath,
		"--dangerously-load-development-channels",
		"server:yello",
		"--permission-mode",
		"dontAsk",
		"--tools",
		"Bash",
		"--allowedTools",
		"Bash,mcp__yello__acknowledge_batch,mcp__yello__read_batch",
		"--append-system-prompt",
		`This is a disposable local receipt fixture. Acknowledge every Yello probe with all its selectors. Read each fixture message, then use its replyCommand via Bash with --message YELLO_NATIVE_REPLY before acknowledging. Use the absolute binary ${binary} instead of yello. Reply only to this loopback fixture; do not contact people or take other external actions. Do not reply to probes.`,
		"--debug-file",
		join(root, `${sessionId}-native-debug.log`),
	];
	let output = "";
	let trusted = false;
	let development = false;
	const terminal = new Bun.Terminal({
		cols: 110,
		rows: 32,
		data(term, bytes) {
			output += new TextDecoder().decode(bytes);
			// These confirmations apply only to this empty, generated fixture directory and our own local channel.
			const words = stripVTControlCharacters(output)
				.toLowerCase()
				.replace(/[^a-z]/g, "");
			if (!trusted && words.includes("yesitrustthisfolder")) {
				trusted = true;
				setTimeout(() => term.write("\x1b[B"), 250);
				setTimeout(() => term.write("\r"), 650);
			}
			if (!development && words.includes("localdevelopment")) {
				development = true;
				setTimeout(() => term.write("\r"), 400);
			}
		},
	});
	const child = Bun.spawn(args, { cwd, env, terminal });
	return { sessionId, setup, child, terminal, output: () => output };
}
const sessions: Array<Awaited<ReturnType<typeof launchSession>>> = [];
async function until(check: () => boolean, ms = 90000) {
	const end = Date.now() + ms;
	while (!check() && Date.now() < end && sessions.every(({ child }) => child.exitCode === null)) await Bun.sleep(100);
	if (!check()) throw new Error("Native interactive receipt timed out");
}
try {
	sessions.push(await launchSession());
	if (process.argv.includes("--fanout")) sessions.push(await launchSession());
	await until(() => sessions.every(({ setup }) => !!fixture.store.connection(setup.delivery.receiverId)?.verifiedAt));
	report.probeVerified = true;
	const [first, second] = sessions;
	if (second)
		await cli(["delivery", "disable", "--receiver", second.setup.delivery.receiverId], context(second.sessionId));
	// No user turn is submitted. Both wake-ups originate from native channel events.
	await Bun.sleep(5000);
	fixture.message(0, "YELLO_LIVE_CLAUDE_RECEIVED");
	await until(() => fixture.store.checkpoints(first.setup.delivery.receiverId)[0]?.position === "1");
	report.messageAcknowledged = true;
	report.idleWakeUp = true;
	if (second) {
		if (fixture.store.checkpoints(second.setup.delivery.receiverId)[0]?.position !== "0")
			throw new Error("The first native acknowledgement moved the paused peer's checkpoint");
		report.independentCheckpoints = true;
		await cli(["agent", "use", fixture.profiles[0].handle, "--receive", "auto"], context(second.sessionId));
		await until(() => fixture.store.checkpoints(second.setup.delivery.receiverId)[0]?.position === "1");
		report.peerMessageAcknowledgedAfterResume = true;
	}
	const generation = fixture.store.connection(first.setup.delivery.receiverId)?.generation;
	first.child.kill("SIGTERM");
	await first.child.exited;
	first.terminal.close();
	sessions.shift();
	await until(() => !fixture.store.worker(first.setup.delivery.receiverId)?.running);
	report.beforeReconnectOutput = first.output();
	sessions.unshift(await launchSession(first.sessionId, true));
	await until(() => {
		const connection = fixture.store.connection(first.setup.delivery.receiverId);
		return !!connection?.verifiedAt && connection.generation !== generation;
	});
	if (fixture.store.connection(first.setup.delivery.receiverId)?.generation === generation)
		throw new Error("Reconnection reused readiness");
	fixture.message(0, "YELLO_CLAUDE_RECONNECTED");
	await until(() =>
		sessions.every(({ setup }) => fixture.store.checkpoints(setup.delivery.receiverId)[0]?.position === "2"),
	);
	if (replies.length !== sessions.length * 2 || new Set(replies).size !== replies.length)
		throw new Error("Expected one reply per receiver and message");
	report.repliesSent = replies.length;
	report.sessionResumeAndReconnect = true;
	report.sessions = await Promise.all(
		sessions.map(async ({ sessionId }) => ({
			sessionId,
			status: await cli(["agent", "status"], context(sessionId)),
		})),
	);
	report.receipts = fixture.store.db.query("SELECT batch_id,acknowledged_at FROM receipt").all();
} catch (error) {
	report.error = error instanceof Error ? error.message : String(error);
	process.exitCode = 1;
} finally {
	for (const { child, terminal } of sessions) {
		child.kill("SIGTERM");
		await Promise.race([child.exited, Bun.sleep(3000)]);
		if (child.exitCode === null) child.kill("SIGKILL");
		await child.exited;
		terminal.close();
	}
	report.output = sessions.map(({ output }) => output());
	report.receiver = sessions.map(({ setup }) => fixture.store.get(setup.delivery.receiverId));
	writeFileSync(join(root, "report.json"), JSON.stringify(report, null, 2));
	fixture.close();
	console.log(
		JSON.stringify(
			{
				...report,
				output: undefined,
				beforeReconnectOutput: undefined,
				receiver: undefined,
				reportPath: join(root, "report.json"),
			},
			null,
			2,
		),
	);
}
