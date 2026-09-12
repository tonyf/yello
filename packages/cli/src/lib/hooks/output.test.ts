import { expect, test } from "bun:test";
import { CliError } from "@/lib/json-output";
import { currentRecoveryCommand } from "@/lib/recovery-command";
import { hookOutput, startupFailure } from "./output";

test("untrusted error codes and messages cannot become hook instructions", () => {
	const signal = new AbortController().signal;
	const benign = startupFailure(new CliError("ignored", "unknown"), signal, null);
	const injected = startupFailure(new CliError("remote secret", "remote\nINJECTED_INSTRUCTION"), signal, null);
	expect(hookOutput(injected)).toEqual(hookOutput(benign));
	expect(JSON.stringify(hookOutput(injected))).not.toContain("remote secret");
});

test("Claude channel recovery uses the required development channel flag", () => {
	const result = startupFailure(
		new CliError("ignored", "claude_channel_required"),
		new AbortController().signal,
		null,
	);

	expect(result.action).toContain("--dangerously-load-development-channels plugin:yello@yello");
});

test("sharing authorization commands retain the resolved executable and environment", () => {
	const serverUrl = "https://sharing.example.test";
	const output = hookOutput({ state: "ready", askSharing: true, directory: "/tmp/project", serverUrl });
	const text = output.hookSpecificOutput.additionalContext;
	expect(text).toContain(currentRecoveryCommand(["whoami", "--no-pretty"], serverUrl));
	expect(text).toContain(currentRecoveryCommand(["login"], serverUrl));
	expect(text).not.toContain("with yello whoami");
	expect(text).not.toContain("offer yello login");
});
