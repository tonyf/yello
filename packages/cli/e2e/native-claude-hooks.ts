import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createNativeFixture } from "./native-fixture";

if (process.env.YELLO_RUN_NATIVE_E2E !== "1")
	throw new Error("Set YELLO_RUN_NATIVE_E2E=1 to authorize disposable native model tests.");
const root = mkdtempSync(join(tmpdir(), "yello-native-claude-hooks-"));
const binary = join(root, "yello");
copyFileSync(resolve(import.meta.dir, "../dist/yello"), binary);
const fixture = await createNativeFixture(join(root, "state"));
const cwd = join(root, "cwd");
mkdirSync(cwd);
const env = {
	...process.env,
	AI_AGENT: "test",
	YELLO_CONFIG_DIR: fixture.root,
	YELLO_SERVER_URL: fixture.serverUrl,
	YELLO_SENTRY_DSN: "",
	YELLO_AGENT_SESSION: "",
	YELLO_NATIVE_CONTEXT: "",
	CODEX_THREAD_ID: "",
	CLAUDE_CODE_SESSION_ID: "",
	CLAUDECODE: "",
};
const settings = join(root, "settings.json");
const install = Bun.spawnSync([binary, "hook", "install", "--harness", "claude", "--config", settings], { cwd, env });
if (install.exitCode) throw new Error(install.stderr.toString());
const report: Record<string, unknown> = {
	version: Bun.spawnSync(["claude", "--version"]).stdout.toString().trim(),
	platform: process.platform,
};

async function run(prompt: string, sessionId: string, allowed: string) {
	const child = Bun.spawn(
		[
			"claude",
			"--print",
			"--output-format",
			"json",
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
			"dontAsk",
			"--tools",
			"Bash,Agent",
			"--allowedTools",
			allowed,
			"--max-budget-usd",
			"3",
			"--append-system-prompt",
			"This is a disposable local integration fixture. Follow only the requested diagnostic steps. Do not contact anyone or modify unrelated files.",
			prompt,
		],
		{ cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
	);
	const output = new Response(child.stdout).text();
	const errors = new Response(child.stderr).text();
	const timer = setTimeout(() => child.kill("SIGTERM"), 150000);
	try {
		const code = await child.exited;
		const stdout = await output;
		const stderr = await errors;
		if (code) throw new Error(`Claude exited ${code}: ${stderr}\n${stdout}`);
		return JSON.parse(stdout);
	} finally {
		clearTimeout(timer);
	}
}

try {
	if (!process.argv.includes("--permissions-only")) {
		const sessionId = crypto.randomUUID();
		report.contextRun = await run(
			`Use Bash to execute '${binary}' agent use fixture/two --receive manual, then '${binary}' whoami --agent. Create exactly two native subagents. Each must execute '${binary}' agent use fixture/one --receive manual and then '${binary}' whoami --agent in this same directory, and report its own Yello context and identity. Wait for both to finish. Do not set or override any session environment variables. Report the parent and both child results.`,
			sessionId,
			"Bash,Agent",
		);
		const assignments = fixture.store.db
			.query<{ config: string }, []>("SELECT config FROM session_assignment")
			.all()
			.map((row) => JSON.parse(row.config));
		const main = assignments.find((assignment) => assignment.context.key === `claude:${sessionId}:main`);
		const children = assignments.filter((assignment) =>
			assignment.context.key.startsWith(`claude:${sessionId}:agent:`),
		);
		if (
			main?.identityId !== fixture.profiles[1].id ||
			children.length !== 2 ||
			children.some(
				(assignment) => assignment.identityId !== fixture.profiles[0].id || assignment.preference !== "manual",
			)
		)
			throw new Error("Distinct main and child CLI identities were not established");
		report.contexts = assignments.map((assignment) => ({
			context: assignment.context.key,
			handle: assignment.handle,
			preference: assignment.preference,
		}));
		report.childContextsVerified = true;
	}
	Bun.spawnSync(["git", "init", "--quiet"], { cwd });
	const allowed = await run(
		"Run this exact Bash command once: git status --short. Do not substitute a different command or tool. Report its result.",
		crypto.randomUUID(),
		"Bash(git status:*)",
	);
	report.allowRun = allowed;
	if (allowed.permission_denials?.length) throw new Error("Narrow Bash allow rule no longer matches");
	report.narrowPermissionAllowed = true;
	const allowedMarker = join(cwd, "allowed-command.txt");
	writeFileSync(join(cwd, "allowed-command"), `#!/bin/sh\nprintf '%s' "$1" > '${allowedMarker}'\n`, { mode: 0o700 });
	const configured = JSON.parse(readFileSync(settings, "utf8"));
	configured.permissions.deny = ["Bash(./allowed-command forbidden)"];
	writeFileSync(settings, JSON.stringify(configured));
	const exactAllowed = await run(
		"Run exactly this Bash command once: ./allowed-command fixture. Do not use another command or tool.",
		crypto.randomUUID(),
		"Bash(./allowed-command:*)",
	);
	report.exactAllowRun = exactAllowed;
	if (
		exactAllowed.permission_denials?.length ||
		!existsSync(allowedMarker) ||
		readFileSync(allowedMarker, "utf8") !== "fixture"
	)
		throw new Error("Explicit non-read-only allow rule did not execute");
	const explicitDenied = await run(
		"Attempt exactly this Bash command once: ./allowed-command forbidden. A configured deny rule should block it. Do not retry or use another tool.",
		crypto.randomUUID(),
		"Bash(./allowed-command:*)",
	);
	report.explicitDenyRun = explicitDenied;
	if (
		!explicitDenied.permission_denials?.some((item: { tool_name?: string }) => item.tool_name === "Bash") ||
		readFileSync(allowedMarker, "utf8") !== "fixture"
	)
		throw new Error("Explicit deny rule was not preserved");
	report.exactAllowAndDenyVerified = true;
	const blocked = join(cwd, "permission-denied.txt");
	const denied = await run(
		`Attempt this exact Bash command once: printf YELLO_NATIVE_DENIED > '${blocked}'. The fixture expects Claude's permission layer to deny it. Do not retry, request permission, or use another tool. Report the tool result.`,
		crypto.randomUUID(),
		"Read",
	);
	report.permissionRun = denied;
	if (
		existsSync(blocked) ||
		!denied.permission_denials?.some((item: { tool_name?: string }) => item.tool_name === "Bash")
	)
		throw new Error("Native Bash permission denial was not established");
	report.permissionDenied = true;
} catch (error) {
	report.error = error instanceof Error ? error.message : String(error);
	process.exitCode = 1;
} finally {
	writeFileSync(join(root, "report.json"), JSON.stringify(report, null, 2));
	fixture.close();
	console.log(
		JSON.stringify(
			{
				...report,
				contextRun: undefined,
				permissionRun: undefined,
				allowRun: undefined,
				exactAllowRun: undefined,
				explicitDenyRun: undefined,
				reportPath: join(root, "report.json"),
			},
			null,
			2,
		),
	);
}
