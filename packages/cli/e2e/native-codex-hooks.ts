import { existsSync } from "node:fs";
import { join } from "node:path";
import { NATIVE_WAIT_MS, nativeGate, until } from "./native-fixture";

if (process.env.YELLO_RUN_NATIVE_E2E !== "1") throw new Error("Set YELLO_RUN_NATIVE_E2E=1 to run this gate.");
const f = await nativeGate("native-codex-hooks", "codex");
let failure: unknown;
try {
	await f.installHooks();
	const socket = join(f.codexHome, "app-server-control", "app-server-control.sock");
	Bun.spawnSync(["codex", "app-server", "daemon", "stop"], { env: f.env });
	f.assert("daemon is stopped before the hook-only run", !existsSync(socket));
	const child = Bun.spawn(
		[
			"codex",
			"--dangerously-bypass-hook-trust",
			"exec",
			"--skip-git-repo-check",
			"--json",
			"--sandbox",
			"workspace-write",
			"--add-dir",
			f.configDir,
			"-c",
			"sandbox_workspace_write.network_access=true",
			"-c",
			"shell_environment_policy.inherit=all",
			`${f.instructions} Run yello agent use fixture/one, then sleep 15. Handle any Stop delivery and finish.`,
		],
		{ cwd: f.cwd, env: f.env, stdout: "pipe", stderr: "pipe" },
	);
	f.children.push({ child });
	const output = new Response(child.stdout).text();
	const errors = new Response(child.stderr).text();
	await until(
		"hook-only session selects the fixture identity",
		() => f.query("SELECT id FROM receiver WHERE handle = 'fixture/one' AND baseline_at IS NOT NULL").length === 1,
	);
	const receiver = f.query<{ id: string; context_key: string }>(
		"SELECT id, context_key FROM receiver WHERE handle = 'fixture/one'",
	)[0];
	f.maximumMessage("Stop");
	await until(
		"Stop hook delivers and receives an acknowledgement",
		() => f.query("SELECT batch_id FROM receipt WHERE receiver_id = ? AND via = 'ack'", receiver.id).length === 1,
	);
	await until("first hook-only process finishes", () => child.exitCode !== null, NATIVE_WAIT_MS);
	f.report.stopOutput = await output;
	f.report.stopErrors = await errors;
	f.assert(
		"hook trust prerequisite is handled for the disposable hooks",
		child.exitCode === 0 && f.hooks().some(({ input }) => input.hook_event_name === "Stop"),
	);
	f.assert(
		"Stop delivery used one continuation block",
		f.query<{ blocks: number }>("SELECT blocks FROM continuation WHERE context_key = ?", receiver.context_key)[0]
			?.blocks === 1,
	);
	f.maximumMessage("UserPromptSubmit");
	const resumed = Bun.spawn(
		[
			"codex",
			"--dangerously-bypass-hook-trust",
			"exec",
			"--skip-git-repo-check",
			"--json",
			"resume",
			receiver.context_key.slice(6),
			`${f.instructions} Handle the prompt delivery, then finish.`,
		],
		{ cwd: f.cwd, env: f.env, stdout: "pipe", stderr: "pipe" },
	);
	f.children.push({ child: resumed });
	const resumedOutput = new Response(resumed.stdout).text();
	const resumedErrors = new Response(resumed.stderr).text();
	await until(
		"prompt hook delivers and receives an acknowledgement",
		() => f.query("SELECT batch_id FROM receipt WHERE receiver_id = ? AND via = 'ack'", receiver.id).length === 2,
	);
	await until("resumed hook-only process finishes", () => resumed.exitCode !== null);
	f.report.promptOutput = await resumedOutput;
	f.report.promptErrors = await resumedErrors;
	f.assert(
		"prompt hook executes in the resumed thread",
		f
			.hooks()
			.some(
				({ input }) =>
					input.hook_event_name === "UserPromptSubmit" && input.session_id === receiver.context_key.slice(6),
			),
	);
	f.assert(
		"hook-only delivery never starts a push connection",
		!f.query("SELECT receiver_id FROM connection").length && !existsSync(socket),
	);
	f.assertMaximum("Stop", receiver.id, f.history());
	f.assertMaximum("UserPromptSubmit", receiver.id, f.history());
} catch (error) {
	failure = error;
} finally {
	await f.finish(failure);
}
