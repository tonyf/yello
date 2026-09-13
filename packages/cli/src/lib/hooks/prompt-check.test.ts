import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeypair } from "@auth/agent";
import { FileAgentStorage } from "@/lib/agent-storage";
import { parseHookInput } from "./input";
import { promptCheck } from "./prompt-check";
import type { NativeRegistration } from "./registration";

const cleanup: Array<() => void | Promise<void>> = [];

afterEach(async () => {
	while (cleanup.length) await cleanup.pop()?.();
});

const serverUrl = "https://test.example";

/** A bound Claude connector whose status answer the test controls. */
async function fixture(stream: { active: boolean } | undefined) {
	const directory = mkdtempSync(join(tmpdir(), "yello-prompt-check-"));
	cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
	const previous = process.env.YELLO_CONFIG_DIR;
	process.env.YELLO_CONFIG_DIR = directory;
	cleanup.push(() => {
		if (previous === undefined) delete process.env.YELLO_CONFIG_DIR;
		else process.env.YELLO_CONFIG_DIR = previous;
	});
	const contextKey = `claude:${crypto.randomUUID()}`;
	const path = join(directory, "native", "claude", "1234.json");
	mkdirSync(join(directory, "native", "claude"), { recursive: true, mode: 0o700 });

	const registration: NativeRegistration = {
		version: 2,
		via: "claude",
		contextKey,
		hostPid: 1234,
		serverUrl,
		generation: crypto.randomUUID(),
		socket: join(directory, "control.sock"),
		token: crypto.randomUUID(),
	};

	writeFileSync(path, JSON.stringify(registration), { mode: 0o600 });
	const requests: string[] = [];

	const server = Bun.serve({
		unix: registration.socket,
		fetch(request) {
			requests.push(request.headers.get("authorization") ?? "");

			return Response.json({
				generation: registration.generation,
				contextKey,
				serverUrl,
				state: "ready",
				...(stream ? { stream } : {}),
			});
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
	const assignment = storage.assignSession(contextKey, null, identity);
	storage.initializeDeliveryPreference({ contextKey, serverUrl, profileId }, "ephemeral", assignment.revision);
	storage.setNativeAttachment({
		version: 1,
		kind: "native-attachment",
		contextKey,
		serverUrl,
		assignmentRevision: assignment.revision,
		identity: { ...identity, profileId },
		connection: { registration: path, generation: registration.generation },
	});

	return {
		context: { harness: "claude" as const, key: contextKey, sessionId: contextKey.slice(7) },
		requests,
		registration,
		pause: () => {
			const current = storage.getDeliveryPreference({ contextKey, serverUrl, profileId })!;
			storage.updateDeliveryPreference(current, assignment.revision, current.revision, {
				selection: current.selection,
				paused: true,
				questionOffered: true,
			});
		},
	};
}

test("UserPromptSubmit input resolves the Claude session like SessionStart does", () => {
	const input = JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "abc", cwd: "/tmp", prompt: "hi" });
	expect(parseHookInput(input, "claude", ["UserPromptSubmit"]).context).toEqual({
		harness: "claude",
		key: "claude:abc",
		sessionId: "abc",
	});
	expect(() => parseHookInput(input, "claude")).toThrow("SessionStart requires a session_id");
});

test("a missing stream yields the arming instruction and a live one stays silent", async () => {
	const missing = await fixture({ active: false });
	const instruction = await promptCheck(missing.context, serverUrl);
	expect(instruction).toContain("Yello stream: disconnected.");
	expect(instruction).toContain("delivery ticket --no-pretty");
	expect(instruction).toContain('description "Yello messages for alice/helper"');
	expect(missing.requests).toEqual([`Bearer ${missing.registration.token}`]);

	expect(await promptCheck((await fixture({ active: true })).context, serverUrl)).toBeUndefined();
	// Connectors without a stream, such as older releases, never trigger an instruction.
	expect(await promptCheck((await fixture(undefined)).context, serverUrl)).toBeUndefined();
});

test("sessions without an attachment, another server, paused delivery, or a dead connector stay silent", async () => {
	const paused = await fixture({ active: false });
	paused.pause();
	expect(await promptCheck(paused.context, serverUrl)).toBeUndefined();
	expect(paused.requests).toHaveLength(0);

	const f = await fixture({ active: false });
	expect(await promptCheck({ harness: "claude", key: "claude:other", sessionId: "other" }, serverUrl)).toBeUndefined();
	expect(await promptCheck(f.context, "https://other.example")).toBeUndefined();
	expect(await promptCheck({ harness: "codex", key: "codex:one", sessionId: "one" }, serverUrl)).toBeUndefined();
	await cleanup.pop()?.();
	expect(await promptCheck(f.context, serverUrl)).toBeUndefined();
});
