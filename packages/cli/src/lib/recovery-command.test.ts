import { expect, test } from "bun:test";
import { cliCommand } from "./current-cli";
import { standaloneActivation } from "./recovery-command";

test("commands preserve arguments without shell expansion or reconstructing configuration", async () => {
	const args = ["--as", "alice/parent", "agent", "create", "--name", "a'b; $(printf EXPANDED)`printf EXPANDED`", ""];
	const command = cliCommand(args, "yello");

	const child = Bun.spawn(
		["/bin/sh", "-c", `yello() { printf '<%s>' "$YELLO_SERVER_URL" "$YELLO_CONFIG_DIR" "$@"; }; ${command}`],
		{
			env: { ...process.env, YELLO_SERVER_URL: "https://local.test", YELLO_CONFIG_DIR: "/tmp/local state" },
			stdout: "pipe",
			stderr: "pipe",
		},
	);

	expect(await new Response(child.stdout).text()).toBe(
		["https://local.test", "/tmp/local state", ...args].map((value) => `<${value}>`).join(""),
	);
	expect(await child.exited).toBe(0);
	expect(command).not.toContain("YELLO_");
});

for (const native of ["CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID", "PI_SESSION_ID", "HERMES_SESSION_ID"]) {
	test(`worker activation clears inherited ${native} and preserves the launcher's configuration`, async () => {
		const activation = standaloneActivation("agent-worker'one");

		const child = Bun.spawn(
			[
				"/bin/sh",
				"-c",
				`${activation}; printf '<%s>' "$CODEX_THREAD_ID" "$CLAUDE_CODE_SESSION_ID" "$PI_SESSION_ID" "$HERMES_SESSION_ID" "$YELLO_AGENT_SESSION" "$YELLO_CONFIG_DIR"`,
			],
			{
				env: { ...process.env, [native]: "inherited-session", YELLO_CONFIG_DIR: "/tmp/worker state" },
				stdout: "pipe",
				stderr: "pipe",
			},
		);

		expect(await new Response(child.stdout).text()).toBe("<><><><><agent-worker'one></tmp/worker state>");
		expect(await child.exited).toBe(0);
	});
}
