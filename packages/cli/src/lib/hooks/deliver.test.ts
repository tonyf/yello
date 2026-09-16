import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { generateKeypair } from "@auth/agent";
import { FileAgentStorage } from "@/lib/agent-storage";
import { type SupervisorState, writeSupervisor } from "./codex-supervisor-state";
import { hookSessionEnd } from "./deliver";
import { parseHookInput } from "./input";
import type { NativeRegistration } from "./registration";

const cleanup: Array<() => void> = [];

afterEach(() => {
	while (cleanup.length) cleanup.pop()?.();
});

function environment(values: Record<string, string>) {
	const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
	Object.assign(process.env, values);
	cleanup.push(() => {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});
}

test("turn hook input accepts only its own events and reports the event", () => {
	const base = { session_id: "thread-1", cwd: "/tmp" };

	for (const event of ["Stop", "UserPromptSubmit"] as const)
		expect(
			parseHookInput(JSON.stringify({ ...base, hook_event_name: event }), "codex", ["Stop", "UserPromptSubmit"]),
		).toMatchObject({ event, context: { key: "codex:thread-1" } });

	expect(() =>
		parseHookInput(JSON.stringify({ ...base, hook_event_name: "SessionStart" }), "codex", [
			"Stop",
			"UserPromptSubmit",
		]),
	).toThrow("Stop or UserPromptSubmit");
	expect(() => parseHookInput(JSON.stringify({ ...base, hook_event_name: "Stop" }), "codex")).toThrow("SessionStart");
	expect(() => parseHookInput(JSON.stringify({ ...base, hook_event_name: "Whatever" }), "codex")).toThrow();
	expect(
		parseHookInput(JSON.stringify({ ...base, hook_event_name: "SessionEnd" }), "codex", ["SessionEnd"]).event,
	).toBe("SessionEnd");
});

test("a thread without a selected identity delivers nothing and ends quietly", async () => {
	const directory = mkdtempSync(join(tmpdir(), "yello-deliver-"));
	cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
	environment({ YELLO_CONFIG_DIR: directory, YELLO_SERVER_URL: "https://test.example" });
	const context = { harness: "codex" as const, key: "codex:orphan", sessionId: "orphan" };
	expect(await hookSessionEnd(context, AbortSignal.timeout(2000))).toBe(false);
});

async function fixture(endpoint: { nativeSocket?: string; desktopSocket?: string }) {
	const directory = mkdtempSync(join(tmpdir(), "yello-deliver-"));
	cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
	const serverUrl = "https://test.example";
	environment({ YELLO_CONFIG_DIR: directory, YELLO_SERVER_URL: serverUrl });
	const context = { harness: "codex" as const, key: "codex:thread-1", sessionId: "thread-1" };

	const registration: NativeRegistration = {
		version: 2,
		via: "codex",
		contextKey: context.key,
		serverUrl,
		generation: crypto.randomUUID(),
		socket: join(directory, "control.sock"),
		token: crypto.randomUUID(),
		...endpoint,
	};

	const path = join(directory, "registration.json");
	writeFileSync(path, JSON.stringify(registration), { mode: 0o600 });
	const requests: string[] = [];

	const server = Bun.serve({
		unix: registration.socket,
		fetch(request) {
			const action = new URL(request.url).pathname;
			requests.push(action);

			return Response.json(
				action === "/drain" ? { presentations: ["Yello test message"] } : { ...registration, state: "ready" },
			);
		},
	});

	cleanup.push(() => {
		server.stop(true);
	});
	const storage = new FileAgentStorage();
	const runtimeId = crypto.randomUUID();
	const profileId = crypto.randomUUID();
	await storage.setAgentConnection(runtimeId, {
		agentId: runtimeId,
		hostId: "host",
		issuer: `${serverUrl}/api/auth`,
		providerName: "Yello",
		mode: "delegated",
		agentKeypair: await generateKeypair(),
		capabilityGrants: [],
		createdAt: Date.now(),
	});
	storage.setIdentity("alice/helper", runtimeId, serverUrl, { profileId, kind: "persistent" });
	const identity = storage.getIdentity("alice/helper", serverUrl)!;
	const assignment = storage.assignSession(context.key, null, identity);
	storage.setNativeAttachment({
		version: 1,
		kind: "native-attachment",
		contextKey: context.key,
		serverUrl,
		assignmentRevision: assignment.revision,
		identity: { ...identity, profileId },
		connection: { registration: path, generation: registration.generation },
	});

	return { context, requests, server, registration, path };
}

async function turnHook(event: "Stop" | "UserPromptSubmit") {
	const child = Bun.spawn(
		[
			process.execPath,
			"--no-env-file",
			resolve(import.meta.dir, "../../index.ts"),
			"hooks",
			"deliver",
			"--via",
			"codex",
		],
		{
			env: { ...process.env },
			stdin: new Blob([JSON.stringify({ hook_event_name: event, session_id: "thread-1", cwd: "/tmp" })]),
			stdout: "pipe",
			stderr: "pipe",
		},
	);

	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);

	return { stdout, stderr, code };
}

for (const endpoint of [{}, { nativeSocket: "/missing/app-server.sock" }, { desktopSocket: "/missing/ipc.sock" }]) {
	for (const event of ["Stop", "UserPromptSubmit"] as const) {
		test(`legacy ${event} stays silent with ${JSON.stringify(endpoint)}`, async () => {
			const f = await fixture(endpoint);
			writeSupervisor(f.path, supervisorFor(f.registration));
			expect(await turnHook(event)).toEqual({ stdout: "", stderr: "", code: 0 });
			expect(f.requests).toEqual([]);
			f.server.stop(true);
			expect(await turnHook(event)).toEqual({ stdout: "", stderr: "", code: 0 });
		});
	}
}

function supervisorFor(registration: NativeRegistration): SupervisorState {
	return {
		version: 1,
		pid: process.pid,
		contextKey: registration.contextKey!,
		serverUrl: registration.serverUrl,
		nativeSocket: registration.nativeSocket,
		desktopSocket: registration.desktopSocket,
		state: "running",
		attempt: 0,
	};
}

test("session end still closes the current connector", async () => {
	const f = await fixture({ nativeSocket: "/missing/app-server.sock" });
	expect(await hookSessionEnd(f.context, AbortSignal.timeout(2000))).toBe(true);
	expect(f.requests).toEqual(["/close"]);
});
