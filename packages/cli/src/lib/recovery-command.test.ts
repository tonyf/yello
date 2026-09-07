import { expect, test } from "bun:test";
import { recoveryCommand } from "@/lib/recovery-command";

test("recovery commands preserve server, configuration, and arguments without shell expansion", async () => {
	const serverUrl = "https://example.test";
	const configDir = "/tmp/a b'$(printf EXPANDED)`printf EXPANDED`";
	const args = ["--as", "alice/parent", "agent", "create", "--name", "a'b; $(printf EXPANDED)"];
	const command = recoveryCommand(args, serverUrl, configDir);
	const process = Bun.spawn(
		["/bin/sh", "-c", `yello() { printf '<%s>' "$YELLO_SERVER_URL" "$YELLO_CONFIG_DIR" "$@"; }; ${command}`],
		{ stdout: "pipe", stderr: "pipe" },
	);
	expect(await new Response(process.stdout).text()).toBe(
		[serverUrl, configDir, ...args].map((value) => `<${value}>`).join(""),
	);
	expect(await process.exited).toBe(0);
});

test("provisioning cleanup clears inherited native context without changing its saved token", async () => {
	const command = recoveryCommand(["logout", "--agent"], "https://example.test", "/tmp/fixture", "agent-retry");
	const child = Bun.spawn(
		[
			"/bin/sh",
			"-c",
			`yello() { printf '%s|%s|%s|%s' "$CODEX_THREAD_ID" "$CLAUDE_CODE_SESSION_ID" "$YELLO_NATIVE_CONTEXT" "$YELLO_AGENT_SESSION"; }; ${command}`,
		],
		{
			env: {
				...process.env,
				CODEX_THREAD_ID: "parent",
				CLAUDE_CODE_SESSION_ID: "old",
				YELLO_NATIVE_CONTEXT: "codex:parent",
			},
			stdout: "pipe",
		},
	);
	expect(await new Response(child.stdout).text()).toBe("|||agent-retry");
	expect(await child.exited).toBe(0);
});
