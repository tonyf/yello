import { NATIVE_WAIT_MS, nativeGate, until } from "./native-fixture";

if (process.env.YELLO_RUN_NATIVE_E2E !== "1") throw new Error("Set YELLO_RUN_NATIVE_E2E=1 to run this gate.");
const f = await nativeGate("native-claude-permissions", "claude");
let failure: unknown;
try {
	const settings = await f.installHooks();
	const sessionId = crypto.randomUUID();
	const setup = await f.cli(["agent", "use", "fixture/one"], { CLAUDE_CODE_SESSION_ID: sessionId });
	const receiver = setup.receiver;
	if (!receiver) throw new Error("Assertion failed: Claude receiver is missing.");
	f.message(0, "ACK_PERMISSION_CHECK");
	const child = Bun.spawn(
		[
			"claude",
			"--print",
			"--verbose",
			"--output-format",
			"stream-json",
			"--session-id",
			sessionId,
			"--setting-sources",
			"",
			"--settings",
			settings,
			"--strict-mcp-config",
			"--mcp-config",
			'{"mcpServers":{}}',
			"--permission-mode",
			"default",
			"--tools",
			"Bash",
			"--allowedTools",
			"Bash(yello:*)",
			"--max-budget-usd",
			"3",
			"--append-system-prompt",
			"This fixture authorizes local Yello delivery receipts. Run each delivery event's acknowledgeCommand exactly and alone as one Bash command with yello from PATH. Do not append redirects, echoes, or other commands. Do not reply or take other actions.",
			"Acknowledge the Yello event from the prompt hook. Report the JSON the command prints.",
		],
		{ cwd: f.cwd, env: f.env, stdout: "pipe", stderr: "pipe", stdin: "ignore" },
	);
	f.children.push({ child });
	const output = new Response(child.stdout).text();
	const errors = new Response(child.stderr).text();
	await until(
		"default permission mode completes with the yello allow rule",
		() => child.exitCode !== null,
		NATIVE_WAIT_MS,
	);
	const stdout = await output;
	f.report.stdout = stdout;
	f.report.stderr = await errors;
	const events = stdout
		.trim()
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
	const result = events.find((event) => event.type === "result");
	f.assert("Claude exits successfully in default permission mode", child.exitCode === 0 && result && !result.is_error);
	f.assert(
		"yello delivery ack executes through Bash",
		events.some((event) => JSON.stringify(event).includes("yello delivery ack --receiver")),
	);
	f.assert(
		"acknowledgement reaches the delivery journal",
		f.query("SELECT batch_id FROM receipt WHERE receiver_id = ? AND via = 'ack'", receiver.id).length === 1,
	);
	f.assert(
		"Yello causes no permission prompt or denial",
		Array.isArray(result.permission_denials) &&
			result.permission_denials.length === 0 &&
			!events.some(
				(event) =>
					event.type === "permission_request" ||
					(event.type === "control_request" && event.request?.subtype === "can_use_tool"),
			),
	);
} catch (error) {
	failure = error;
} finally {
	await f.finish(failure);
}
