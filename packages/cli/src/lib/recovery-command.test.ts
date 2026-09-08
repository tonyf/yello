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

test("provisioning cleanup clears inherited native session variables without changing its saved token", async () => {
	const command = recoveryCommand(["logout", "--agent"], "https://example.test", "/tmp/fixture", "agent-retry");
	expect(command).toContain(" CODEX_THREAD_ID= CLAUDE_CODE_SESSION_ID= YELLO_AGENT_SESSION=agent-retry yello ");
	expect(command).not.toContain("YELLO_NATIVE_CONTEXT");
	const child = Bun.spawn(
		[
			"/bin/sh",
			"-c",
			`yello() { printf '%s|%s|%s' "$CODEX_THREAD_ID" "$CLAUDE_CODE_SESSION_ID" "$YELLO_AGENT_SESSION"; }; ${command}`,
		],
		{
			env: {
				...process.env,
				CODEX_THREAD_ID: "parent",
				CLAUDE_CODE_SESSION_ID: "old",
			},
			stdout: "pipe",
		},
	);
	expect(await new Response(child.stdout).text()).toBe("||agent-retry");
	expect(await child.exited).toBe(0);
});

test("a recovery command without a session leaves the native session variables alone", () => {
	const command = recoveryCommand(["agent", "status"], "https://example.test", "/tmp/fixture");
	expect(command).toBe("YELLO_SERVER_URL=https://example.test YELLO_CONFIG_DIR=/tmp/fixture yello agent status");
});
