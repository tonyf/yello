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

for (const native of ["CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID"]) {
	test(`worker cleanup clears inherited ${native}`, async () => {
		const command = recoveryCommand(
			["logout", "--agent"],
			"https://example.test",
			"/tmp/review-unused",
			"agent-worker",
		);

		const child = Bun.spawn(
			[
				"/bin/sh",
				"-c",
				`yello() { printf '<%s>' "$CODEX_THREAD_ID" "$CLAUDE_CODE_SESSION_ID" "$YELLO_AGENT_SESSION" "$@"; }; ${command}`,
			],
			{
				env: { ...process.env, [native]: "inherited-session" },
				stdout: "pipe",
				stderr: "pipe",
			},
		);

		expect(await new Response(child.stdout).text()).toBe("<><><agent-worker><logout><--agent>");
		expect(await child.exited).toBe(0);
	});
}
