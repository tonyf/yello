import { afterEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { FileAgentStorage } from "@/lib/agent-storage";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { provisioningServer } from "./fixtures/provisioning-server";
import { readRegistration, registrationRequest } from "./registration";

const cleanup: Array<() => void | Promise<void>> = [];

afterEach(async () => {
	while (cleanup.length) await cleanup.pop()?.();
});

function fixture(via: "pi" | "hermes", login = true) {
	const directory = mkdtempSync(join(tmpdir(), `yello-${via}-command-`));
	const api = provisioningServer();
	const storage = new FileAgentStorage(join(directory, "state.json"));

	if (login)
		new FileHumanCredentialStorage(storage.file).set(api.origin, {
			accessToken: "test-only-human",
			tokenType: "Bearer",
			expiresAt: new Date(Date.now() + 60000).toISOString(),
		});
	cleanup.push(() => {
		api.close();
		rmSync(directory, { recursive: true, force: true });
	});

	const env = {
		...process.env,
		YELLO_SENTRY_DSN: "",
		YELLO_CONFIG_DIR: directory,
		YELLO_SERVER_URL: api.origin,
		CODEX_THREAD_ID: "",
		CLAUDE_CODE_SESSION_ID: "",
		YELLO_AGENT_SESSION: "",
		PI_SESSION_ID: "",
		HERMES_SESSION_ID: "",
		[via === "pi" ? "PI_SESSION_ID" : "HERMES_SESSION_ID"]: `${via}-test`,
	};

	const start = () => {
		const child = spawn(
			process.execPath,
			["--no-env-file", resolve(import.meta.dir, "../../index.ts"), "hooks", via, "--context", `${via}-test`],
			{
				cwd: directory,
				env,
				stdio: "pipe",
			},
		);

		const reader = createInterface({ input: child.stdout });

		const context = new Promise<{ type: string; state: string; content: string }>((resolve, reject) => {
			reader.once("line", (line) => {
				try {
					const event = JSON.parse(line);

					if (via === "hermes")
						child.stdin.write(JSON.stringify({ type: "context_ready", contextKey: `hermes:hermes-test` }) + "\n");
					resolve(event);
				} catch (error) {
					reject(error);
				}
			});
			child.once("error", reject);
		});

		const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
		const stderr: string[] = [];
		child.stderr.on("data", (data) => stderr.push(data.toString()));
		cleanup.push(async () => {
			child.kill("SIGTERM");
			await exited;
			reader.close();
		});
		child.stdin.write(
			JSON.stringify({ type: "session_info", contextKey: `${via}:${via}-test`, name: "Native fixture" }) + "\n",
		);

		return { child, context, exited, stderr };
	};

	return { directory, storage, api, env, start };
}

test.each(["pi", "hermes"] as const)(
	"%s connector provisions once, supports native CLI lookup, and removes its registration on EOF",
	async (via) => {
		const f = fixture(via);
		const first = f.start();
		const startup = await first.context;
		expect(startup.content).toContain("alice/payments");
		expect(startup.content).toContain("Investigating the payments integration");
		expect(startup.content).not.toMatch(/pending|Run |question|initializing/);
		expect(startup.content).toContain("private");
		expect(startup).toMatchObject({
			type: "context",
			state: "pending",
			content: expect.stringContaining("alice/"),
		});
		expect(f.storage.getStartup(`${via}:${via}-test`)).not.toBeNull();
		expect(f.storage.getStartup(`${via}:${via}-test`)?.sharingQuestionOffered).toBeUndefined();
		const attachment = f.storage.getNativeAttachment(`${via}:${via}-test`);
		expect(attachment).not.toBeNull();

		if (!attachment) throw new Error("Native attachment missing");
		const path = attachment.connection.registration;
		expect(readRegistration(path)).toMatchObject({ via, contextKey: `${via}:${via}-test` });
		expect(await registrationRequest(readRegistration(path), "status", `${via}:${via}-test`)).toMatchObject({
			state: "ready",
		});

		const status = Bun.spawn(
			[
				process.execPath,
				"--no-env-file",
				resolve(import.meta.dir, "../../index.ts"),
				"agent",
				"status",
				"--no-pretty",
			],
			{ env: f.env, stdout: "pipe", stderr: "pipe" },
		);

		const output = await new Response(status.stdout).text();
		expect(await status.exited, await new Response(status.stderr).text()).toBe(0);
		expect(output).toContain("alice/");
		const nameDeadline = Date.now() + 3000;

		while (f.api.state.profileName !== "Native fixture" && Date.now() < nameDeadline) await Bun.sleep(10);
		expect(f.api.state.profileName).toBe("Native fixture");
		f.api.state.profileKind = "persistent";
		first.child.stdin.write(
			JSON.stringify({
				type: "session_info",
				contextKey: `${via}:${via}-test`,
				name: "Preserve the persistent role",
			}) + "\n",
		);
		await Bun.sleep(100);
		expect(f.api.state.profileUpdates).toEqual([{ name: "Native fixture" }]);
		first.child.stdin.end();
		await first.exited;
		expect(existsSync(path)).toBe(false);
		f.api.state.peerDescription = "Reviewing settlement after payments";
		const resumed = f.start();
		const resumedContext = await resumed.context;
		expect(resumedContext.type).toBe("context");
		expect(resumedContext.content).toContain("alice/");
		expect(resumedContext.content).toContain("Reviewing settlement after payments");
		expect(resumedContext.content).not.toContain("Investigating the payments integration");
		expect(f.api.state.registrations).toBe(1);
	},
);

test.each(["pi", "hermes"] as const)(
	"%s startup and resume leave persistent delivery selection available for an explicit request",
	async (via) => {
		const f = fixture(via);
		f.api.state.profileKind = "persistent";
		const first = f.start();
		await first.context;
		const target = { contextKey: `${via}:${via}-test`, serverUrl: f.api.origin, profileId: "profile-hook" };
		const preference = f.storage.getDeliveryPreference(target);
		expect(preference).toMatchObject({ selection: { mode: "unconfigured" }, questionOffered: false });
		first.child.stdin.end();
		await first.exited;
		const resumed = f.start();
		await resumed.context;
		expect(f.storage.getDeliveryPreference(target)).toEqual(preference);
	},
);

test.each(["pi", "hermes"] as const)(
	"%s startup without login returns an actionable UI warning without provisioning",
	async (via) => {
		const f = fixture(via, false);
		const connection = f.start();
		expect(await connection.context).toMatchObject({
			type: "context",
			state: "needs_action",
			content: expect.stringContaining("yello login"),
		});
		expect(f.api.state.registrations).toBe(0);

		const whoami = Bun.spawn(
			[
				process.execPath,
				"--no-env-file",
				resolve(import.meta.dir, "../../index.ts"),
				"agent",
				"whoami",
				"--no-pretty",
			],
			{ env: f.env, stdout: "pipe", stderr: "pipe" },
		);

		const failure = JSON.parse(await new Response(whoami.stderr).text()).error;
		expect(await whoami.exited).toBe(1);
		expect(failure).toMatchObject({ code: "session_unassigned", details: { contextKey: `${via}:${via}-test` } });
		expect(failure.message).toContain("yello agent status");
		expect(failure.message).toContain("/yello-reconnect");
		expect(failure.message).toContain("Keep the saved startup attempt");
		expect(failure.message).not.toContain("yello agent use");
		expect(f.api.state.registrations).toBe(0);
	},
);
