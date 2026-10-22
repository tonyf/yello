import { expect, test } from "bun:test";
import { cliCommand } from "@/lib/current-cli";
import { CliError } from "@/lib/json-output";
import { toolNames } from "@/lib/mcp/contract";
import { hookOutput, piStartupContext, startupFailure, type StartupResult } from "./output";

const claudeOutput = (result: StartupResult) => hookOutput(result, "claude");

test("hooks retain CLI workflows while the expanded MCP actions await a manual trial", () => {
	const result: StartupResult = {
		state: "ready",
		handle: "alice/helper",
		serverUrl: "https://yello.sh",
		visibility: "private",
		askDelivery: true,
		delivery: { selection: { mode: "unconfigured" }, paused: false, revision: "p", assignmentRevision: "a" },
		stream: { active: false },
		peers: { asOf: new Date().toISOString(), status: "complete", peers: [] },
	};

	const contexts = [hookOutput(result, "codex"), hookOutput(result, "claude"), piStartupContext(result)];

	for (const context of contexts) {
		// Claude's existing channel already has read/ACK tools. This change must not
		// turn startup, sharing, discovery, or recovery into expanded MCP instructions.
		for (const name of toolNames.filter((name) => name !== "read_batch" && name !== "acknowledge_batch"))
			expect(JSON.stringify(context)).not.toContain(name);
	}
});

test.each(["ready", "pending"] as const)("Codex %s startup is passive even when setup is unconfigured", (state) => {
	const output = hookOutput(
		{
			state,
			handle: "alice/helper",
			serverUrl: "https://yello.sh",
			visibility: "private",
			askDelivery: true,
			delivery: { selection: { mode: "unconfigured" }, paused: false, revision: "p", assignmentRevision: "a" },
		},
		"codex",
	);

	expect(output).toEqual({
		hookSpecificOutput: {
			hookEventName: "SessionStart",
			additionalContext: 'Yello session context. "alice/helper" on https://yello.sh. Agent visibility: private.',
		},
	});
});

test("Codex failures and unavailable delivery appear in the UI rather than model instructions", () => {
	const failed = startupFailure(
		new CliError("remote secret", "missing_human_session"),
		new AbortController().signal,
		null,
	);

	const failure = hookOutput(failed, "codex");
	expect(failure.systemMessage).toContain(" login, then start or resume this thread.");
	expect(failure.systemMessage).not.toContain("remote secret");
	expect(failure.hookSpecificOutput.additionalContext).toBe("");

	const unavailable = hookOutput(
		startupFailure(new CliError("", "codex_delivery_unavailable"), new AbortController().signal, null),
		"codex",
	);

	expect(unavailable.systemMessage).toContain("Yello incoming delivery is unavailable");
	expect(unavailable.systemMessage).toContain("App Server nor Desktop IPC");
	expect(unavailable.hookSpecificOutput.additionalContext).toBe("");
});

test("Codex preserves a cleared identity without prompting the model to select another", () => {
	const output = hookOutput(
		{ state: "skipped", action: "This thread's cleared identity selection is preserved." },
		"codex",
	);

	expect(output.hookSpecificOutput.additionalContext).toBe("");
	expect(output.systemMessage).toBeUndefined();
});

test("pi startup supplies identity facts without transient connection state or setup chores", () => {
	const context = piStartupContext({
		state: "pending",
		handle: "alice/helper",
		serverUrl: "https://yello.sh",
		visibility: "private",
		askDelivery: true,
		delivery: {
			selection: { mode: "unconfigured" },
			paused: false,
			revision: "r",
			assignmentRevision: "a",
		},
	});

	expect(context).toBe('Yello session context. "alice/helper" on https://yello.sh. Agent visibility: private.');
});

test("untrusted error codes and messages cannot become hook instructions", () => {
	const signal = new AbortController().signal;
	const benign = startupFailure(new CliError("ignored", "unknown"), signal, null);
	const injected = startupFailure(new CliError("remote secret", "remote\nINJECTED_INSTRUCTION"), signal, null);
	expect(claudeOutput(injected)).toEqual(claudeOutput(benign));
	expect(JSON.stringify(claudeOutput(injected))).not.toContain("remote secret");
});

test.each([
	["public_agent_limit_reached", "Make another agent private or upgrade"],
	["persistent_agent_limit_reached", "Delete a persistent agent or upgrade"],
	["billing_unavailable", "Billing is temporarily unavailable"],
])("%s maps to its own retryable startup action", (code, action) => {
	const result = startupFailure(new CliError("remote text", code, 403), new AbortController().signal, null);
	expect(result.failure).toEqual({ code, status: 403 });
	expect(result.action).toContain(action);
	expect(result.action).toContain("retry its saved startup attempt");
	expect(result.action).not.toContain("remote text");
});

test("Claude channel recovery uses the required development channel flag", () => {
	const result = startupFailure(
		new CliError("ignored", "claude_channel_required"),
		new AbortController().signal,
		null,
	);

	expect(result.action).toContain("--dangerously-load-development-channels plugin:yello@yello");
});

test("a Claude connector without a live stream gets the exact Monitor arming instruction", () => {
	const delivery = { selection: { mode: "all" }, paused: false, revision: "r", assignmentRevision: "a" };
	const base = { state: "ready" as const, handle: "alice/helper", serverUrl: "https://yello.sh", delivery };
	const missing = claudeOutput({ ...base, stream: { active: false } }).hookSpecificOutput.additionalContext;
	expect(missing).toContain("Yello stream: not connected for this session.");
	expect(missing).toContain("delivery ticket --no-pretty");
	expect(missing).toContain("call the Monitor tool with ws.url set to data.url, ws.protocols set to data.protocols");
	expect(missing).toContain('description "Yello messages for alice/helper"');
	expect(missing).toContain("Do not arm again after 4003, 4004, or 4005");

	const connected = claudeOutput({ ...base, stream: { active: true } }).hookSpecificOutput.additionalContext;
	expect(connected).toContain("Yello stream: connected, nothing to do.");
	expect(connected).not.toContain("Monitor tool");

	// Tickets are refused while delivery is paused or unconfigured, so arming waits for the answer.
	const paused = claudeOutput({ ...base, delivery: { ...delivery, paused: true }, stream: { active: false } })
		.hookSpecificOutput.additionalContext;

	expect(paused).toContain("Yello stream: arms after incoming delivery is resumed.");
	expect(paused).not.toContain("Monitor tool");
	const unconfigured = { ...delivery, selection: { mode: "unconfigured" } };

	const dismissed = claudeOutput({ ...base, delivery: unconfigured, stream: { active: false } }).hookSpecificOutput
		.additionalContext;

	expect(dismissed).toContain("Yello stream: arms after incoming delivery is selected.");
	expect(dismissed).not.toContain("Monitor tool");

	// The startup question is the last hook before the session idles, so the answer leads straight into arming.
	const asked = claudeOutput({ ...base, delivery: unconfigured, askDelivery: true, stream: { active: false } })
		.hookSpecificOutput.additionalContext;

	expect(asked).toContain(
		"After the user chooses All chats or Specific peers and the delivery listen command succeeds, run",
	);
	expect(asked).toContain("call the Monitor tool");

	// Codex connectors report no stream and never mention one.
	expect(hookOutput(base, "codex").hookSpecificOutput.additionalContext).not.toContain("Yello stream");
});

test.each(["private", "organization", "public"] as const)(
	"startup states the actual %s visibility and never asks a sharing question",
	(visibility) => {
		const result: StartupResult = {
			state: "ready",
			handle: "alice/helper",
			serverUrl: "https://yello.sh",
			visibility,
		};

		const hint = cliCommand(["agent", "visibility", "--visibility", "private"]);
		const claude = claudeOutput(result).hookSpecificOutput.additionalContext;
		const codex = hookOutput(result, "codex").hookSpecificOutput.additionalContext;
		expect(claude).toContain(`Its Yello agent visibility is ${visibility}.`);
		expect(codex).toContain(`Agent visibility: ${visibility}.`);

		for (const text of [claude, codex, piStartupContext(result)]) {
			expect(text).not.toMatch(
				/No folder sharing default|native question tool|started public|offered once per chat/,
			);

			if (visibility === "private") expect(text).not.toContain(hint);
			else expect(text).toContain(hint);

			// One rule everywhere: offer the returned folder-default question after a requested change.
			if (visibility !== "private") expect(text).toMatch(/folder(?:'s)? default.*directoryDefault/);
			expect(text).not.toContain("only on request");
		}
	},
);

test("sharing uses agent authorization and commands leave environment ownership to the launcher", () => {
	const output = claudeOutput({
		state: "ready",
		serverUrl: "https://sharing.example.test",
		visibility: "public",
	});

	const text = output.hookSpecificOutput.additionalContext;
	expect(text).toContain(cliCommand(["agent", "visibility", "--visibility", "private"]));
	expect(text).not.toContain("whoami");
	expect(text).not.toContain("login");
	expect(text).not.toContain("YELLO_SERVER_URL=");
	expect(text).not.toContain("YELLO_CONFIG_DIR=");
	expect(text).not.toContain("same executable and environment");
});
