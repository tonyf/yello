import { expect } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { FileAgentStorage } from "../../src/lib/agent-storage";
import { fakeCodexServer } from "../../src/lib/delivery/fixtures/fake-codex-server";
import { closeRegistration, readRegistration, verifyRegistration } from "../../src/lib/hooks/registration";
import { socketIsUnavailable } from "../../src/lib/hooks/registration-file";
import { YelloState } from "../../src/lib/state-schema";
import type { CliE2EHarness } from "./harness";

/** Exercise installed defaults separately from the harness's explicitly overridden agent stores. */
export async function exerciseDefaultState(harness: CliE2EHarness) {
	const home = join(harness.temporaryRoot, "default home");
	const bin = join(home, "bin");
	mkdirSync(bin, { recursive: true });
	symlinkSync(harness.executable, join(bin, "yello"));
	const file = join(home, ".config", "yello", "state.json");

	const legacy = [
		join(home, ".yello", "credentials.json"),
		join(home, ".config", "yello", "agent-auth-v2", "state.json"),
	];

	for (const path of legacy) {
		mkdirSync(join(path, ".."), { recursive: true });
		writeFileSync(path, "old state must not be read");
	}

	const threadId = `default-${harness.runId}`;

	const env = {
		HOME: home,
		PATH: `${bin}:${process.env.PATH}`,
		YELLO_CONFIG_DIR: undefined,
		CODEX_THREAD_ID: threadId,
		CLAUDE_CODE_SESSION_ID: "",
		YELLO_AGENT_SESSION: "",
		YELLO_CODEX_NATIVE_SOCKET: "",
		CODEX_HOME: join(home, "codex"),
	};

	const run = async (args: string[], overrides: Record<string, string | undefined> = {}, input?: string) => {
		const result = await harness.alice.run(args, { env: { ...env, ...overrides }, input });
		expect(result.exitCode, result.stderr).toBe(0);

		return JSON.parse(result.stdout);
	};

	// Both overrides unset: these local operations cannot contact production.
	const missing = await run(["agent", "status", "--no-pretty"], { YELLO_SERVER_URL: undefined });
	expect(missing.data.state).toBe("unassigned");
	const logout = await run(["logout", "--no-pretty"], { YELLO_SERVER_URL: undefined });
	expect(logout.meta.serverUrl).toBe("https://yello.sh");
	expect(logout.data.reason).toBe("not_authenticated");
	expect(existsSync(file)).toBe(false);

	// Human login and native startup use the real local server with only the server override.
	const login = harness.alice.spawn(["login", "--headless", "--no-pretty"], { env });

	const approval = z.object({ data: z.object({ userCode: z.string() }) }).parse(
		await login.readJsonLine((value) => {
			return z.object({ type: z.literal("login.approval_required") }).safeParse(value).success;
		}, 30_000),
	);

	await harness.aliceHuman.approveDevice(approval.data.userCode);
	const loggedIn = await login.waitForExit();
	expect(loggedIn.exitCode, loggedIn.stderr).toBe(0);
	expect((await run(["whoami", "--no-pretty"])).data.user.id).toBe(harness.fixtures.alice.userId);

	const native = fakeCodexServer(threadId);
	const storage = new FileAgentStorage(file, { readOnly: true });

	try {
		const hookArgs = ["hooks", "session-start", "--via", "codex", "--native-socket", native.path];
		const input = JSON.stringify({ hook_event_name: "SessionStart", session_id: threadId, cwd: home });
		const hook = await run(hookArgs, {}, input);
		const context = hook.hookSpecificOutput.additionalContext;
		expect(context).toContain("Yello session context.");
		expect(context).not.toContain("run yello agent visibility --no-pretty");
		expect(context).not.toContain("YELLO_CONFIG_DIR=");
		expect(context).not.toContain("YELLO_SERVER_URL=");
		expect(context).not.toContain(harness.executable);
		const assignment = storage.getAssignment(`codex:${threadId}`);

		if (!assignment) throw new Error("Default-store startup did not select an identity");
		const saved = YelloState.parse(JSON.parse(readFileSync(file, "utf8")));
		expect(Object.keys(saved.humanCredentials)).toEqual([harness.serverOrigin]);
		expect(saved.agent.assignments[`codex:${threadId}`]).toEqual(assignment);
		expect(storage.getNativeAttachment(`codex:${threadId}`)?.connection.registration).toStartWith(
			join(home, ".config", "yello", "native"),
		);
		expect((await run(hookArgs, {}, input)).hookSpecificOutput.additionalContext).toContain(assignment.handle);
		expect(storage.getAssignment(`codex:${threadId}`)).toEqual(assignment);

		await run(["logout", "--no-pretty"]);
		expect((await run(["agent", "whoami", "--no-pretty"])).data.agent.handle).toBe(assignment.handle);
		expect((await run(["agent", "visibility", "--no-pretty"])).data.agent.handle).toBe(assignment.handle);
		expect(YelloState.parse(JSON.parse(readFileSync(file, "utf8"))).humanCredentials).toEqual({});
		const attachment = storage.getNativeAttachment(`codex:${threadId}`);

		if (!attachment) throw new Error("Human logout removed the native attachment");
		expect(
			(
				await verifyRegistration(
					readRegistration(attachment.connection.registration),
					`codex:${threadId}`,
					harness.serverOrigin,
				)
			).state,
		).toBe("ready");
	} finally {
		const attachment = storage.getNativeAttachment(`codex:${threadId}`);

		if (attachment) {
			const registration = readRegistration(attachment.connection.registration);

			await closeRegistration(registration).catch(async (error) => {
				// The connector can close its socket before the close response reaches this process.
				if (!(await socketIsUnavailable(registration.socket))) throw error;
			});
		}

		native.close();
		const assignment = storage.getAssignment(`codex:${threadId}`);

		if (assignment) await run(["agent", "logout", assignment.handle, "--no-pretty"]);
	}

	chmodSync(file, 0o640);
	const before = readFileSync(file, "utf8");
	await run(["agent", "status", "--no-pretty"], { YELLO_SERVER_URL: undefined });
	expect(readFileSync(file, "utf8")).toBe(before);
	expect(statSync(file).mode & 0o777).toBe(0o640);

	for (const path of legacy) expect(readFileSync(path, "utf8")).toBe("old state must not be read");
}
