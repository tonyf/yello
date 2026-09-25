import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { generateKeypair } from "@auth/agent";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { FileAgentStorage, type StartupRecord } from "@/lib/agent-storage";
import { fakeCodexServer } from "@/lib/delivery/fixtures/fake-codex-server";
import { expireEndedAgent } from "./archive-agent";
import type { NativeAttachment } from "./attachment";
import { supervisorIsLive, supervisorPath, writeSupervisor } from "./codex-supervisor-state";
import { runConnector } from "./connector";
import { hookSessionEnd } from "./deliver";
import { appServerHostsThread, connectionFor } from "./host-connection";
import { inspectStartup } from "./identity";
import { parseHookInput } from "./input";
import { claimNativeContext } from "./native-owner";
import { claudeRegistrationPath, codexRegistrationPath } from "./native-paths";
import { closeRegistration, readRegistration, registrationRequest, verifyRegistration } from "./registration";
import { inspectStartupStatus } from "./startup-status";

const cleanup: Array<() => void | Promise<void>> = [];

afterEach(async () => {
	while (cleanup.length) await cleanup.pop()?.();
});

function fixture() {
	const directory = mkdtempSync(join(tmpdir(), "yello-hooks-"));
	cleanup.push(() => rmSync(directory, { recursive: true, force: true }));

	return directory;
}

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

function startup(contextKey: string): StartupRecord {
	return {
		version: 1,
		contextKey,
		serverUrl: "https://test.example",
		attemptId: `agent-${crypto.randomUUID()}`,
		phase: "reserved",
		expectedRevision: null,
	};
}

async function provision(storage: FileAgentStorage, record: StartupRecord) {
	storage.reserveStartup(record, { name: "Hook", username: "hook", phase: "ready", identities: [] });
	const key = `explicit:${record.attemptId}`;
	storage.setProvisioning(key, record.serverUrl, {
		name: "Hook",
		username: "hook",
		phase: "registering",
		identities: [],
	});
	storage.trackProvisioning(key, record.serverUrl);
	const runtimeId = crypto.randomUUID();
	await storage.setAgentConnection(runtimeId, {
		agentId: runtimeId,
		hostId: "host",
		issuer: `${record.serverUrl}/api/auth`,
		providerName: "Yello",
		mode: "delegated",
		agentKeypair: await generateKeypair(),
		capabilityGrants: [],
		createdAt: Date.now(),
	});
	storage.commitRegistration(key, runtimeId, record.serverUrl, null, {
		expected: null,
		value: {
			handle: `alice/hook-${record.contextKey.split(":")[1]}`,
			profileId: crypto.randomUUID(),
			kind: "ephemeral",
		},
	});
	const provisioned = storage.getStartup(record.contextKey);

	if (!provisioned?.identity) throw new Error("missing provisioned identity");

	return provisioned;
}

async function selected(storage: FileAgentStorage, record: StartupRecord) {
	const provisioned = await provision(storage, record);

	if (!provisioned.identity) throw new Error("missing identity");
	storage.assignSession(record.contextKey, null, provisioned.identity, record.attemptId);
	const result = storage.getStartup(record.contextKey);

	if (!result) throw new Error("missing selected startup");

	return result;
}

/** The hook's attachment record names the connector authority it verified. */
function attach(storage: FileAgentStorage, record: StartupRecord, path: string, generation: string) {
	if (!record.identity?.profileId || !record.assignmentRevision) throw new Error("missing selected identity");

	const attachment: NativeAttachment = {
		version: 1,
		kind: "native-attachment",
		contextKey: record.contextKey,
		serverUrl: record.serverUrl,
		identity: { ...record.identity, profileId: record.identity.profileId },
		assignmentRevision: record.assignmentRevision,
		connection: { registration: path, generation },
	};

	storage.setNativeAttachment(attachment);

	return attachment;
}

async function waitFile(path: string) {
	const deadline = Date.now() + 3000;

	while (!existsSync(path)) {
		if (Date.now() > deadline) throw new Error("registration did not appear");
		await Bun.sleep(10);
	}

	return readRegistration(path);
}

test("hook payload selects its exact native thread and ignores untrusted fields", () => {
	const input = {
		hook_event_name: "SessionStart",
		session_id: "child-1",
		cwd: "/tmp",
		source: "compact",
		CODEX_THREAD_ID: "parent",
		command: "do not execute",
	};

	expect(parseHookInput(JSON.stringify(input), "codex").context).toEqual({
		key: "codex:child-1",
		harness: "codex",
		sessionId: "child-1",
	});

	for (const data of [
		"{}",
		"null",
		"[]",
		"1",
		"{}{}",
		JSON.stringify({ ...input, cwd: "." }),
		JSON.stringify({ ...input, session_id: "bad/id" }),
		JSON.stringify({ ...input, extra: "x".repeat(65536) }),
	])
		expect(() => parseHookInput(data, "claude")).toThrow();
});

test("native reservation and remote commit retain recovery ownership across crashes", async () => {
	const storage = new FileAgentStorage(join(fixture(), "state.json"));
	const record = startup("codex:one");
	const provisioned = await provision(storage, record);
	expect(provisioned.phase).toBe("provisioned");
	expect(provisioned.attemptId).toBe(record.attemptId);
	expect(typeof provisioned.identity?.assignmentRevision).toBe("string");
	expect(storage.getAssignment(record.contextKey)).toBeNull();

	const duplicate = storage.reserveStartup(startup(record.contextKey), {
		name: "other",
		username: "other",
		phase: "ready",
		identities: [],
	});

	expect(duplicate.attemptId).toBe(record.attemptId);

	if (!provisioned.identity) throw new Error("identity missing");
	const assignment = storage.assignSession(record.contextKey, null, provisioned.identity, record.attemptId);
	expect(storage.getStartup(record.contextKey)).toMatchObject({
		phase: "selected",
		assignmentRevision: assignment.revision,
	});
	expect(
		storage.assignSession(record.contextKey, assignment.revision, provisioned.identity, record.attemptId).revision,
	).toBe(assignment.revision);
	expect(inspectStartup(storage, record.contextKey, record.serverUrl)).toMatchObject({ skipped: false });
	storage.clearAssignment(record.contextKey, assignment.revision);
	expect(inspectStartup(storage, record.contextKey, record.serverUrl)).toEqual({ skipped: true });
});

test("manual selection and credential replacement win over delayed startup selection", async () => {
	const storage = new FileAgentStorage(join(fixture(), "state.json"));
	const record = await provision(storage, startup("claude:one"));

	if (!record.identity) throw new Error("identity missing");
	const identity = record.identity;
	storage.clearAssignment(record.contextKey, null);
	expect(() => storage.assignSession(record.contextKey, null, identity, record.attemptId)).toThrow(
		"assignment changed",
	);
	expect(storage.getStartup(record.contextKey)?.phase).toBe("provisioned");
	const other = await provision(storage, startup("claude:two"));

	if (!other.identity) throw new Error("identity missing");
	const otherIdentity = other.identity;
	storage.setIdentity(other.identity.handle, other.identity.agentId, other.serverUrl, {
		profileId: other.identity.profileId,
	});
	expect(() => storage.assignSession(other.contextKey, null, otherIdentity, other.attemptId)).toThrow(
		"credentials changed",
	);
	expect(() => inspectStartup(storage, other.contextKey, "https://other.example")).toThrow("original Yello server");
});

test.each(["reserved", "provisioned", "selected"] as const)(
	"startup diagnostics follow manual selection changes after %s startup",
	async (phase) => {
		for (const action of ["use", "unuse"]) {
			const storage = new FileAgentStorage(join(fixture(), "state.json"));
			const initial = startup("codex:one");

			const record =
				phase === "selected"
					? await selected(storage, initial)
					: phase === "provisioned"
						? await provision(storage, initial)
						: storage.reserveStartup(initial, { name: "Hook", username: "hook", phase: "ready", identities: [] });

			storage.setStartupFailure(record, { code: "http_503", status: 503 });
			const saved = storage.getStartup(record.contextKey);
			const diagnostic = inspectStartupStatus(storage, record.contextKey);
			expect(diagnostic).toMatchObject({
				attemptId: record.attemptId,
				phase,
				failure: { code: "http_503", status: 503 },
			});

			const revision = storage.getAssignment(record.contextKey)?.revision ?? null;

			if (phase === "selected" && record.identity) {
				storage.assignSession(record.contextKey, revision, record.identity);
				expect(inspectStartupStatus(storage, record.contextKey)).toEqual(diagnostic);
			}

			if (action === "use") {
				const other = await provision(storage, startup("codex:two"));

				if (!other.identity) throw new Error("missing replacement identity");
				storage.assignSession(record.contextKey, revision, other.identity);
			} else storage.clearAssignment(record.contextKey, revision);

			expect(inspectStartup(storage, record.contextKey, record.serverUrl)).toEqual({ skipped: true });
			expect(inspectStartupStatus(storage, record.contextKey)).toBeNull();
			expect(storage.getStartup(record.contextKey)).toEqual(saved);
		}
	},
);

test.each([false, true])(
	"Claude MCP initialization and hook binding commute (initialize first: %s)",
	async (initializeFirst) => {
		const directory = fixture();
		environment({ YELLO_CONFIG_DIR: directory });
		const storage = new FileAgentStorage();
		const record = await selected(storage, startup("claude:one"));
		const path = join(directory, "registration.json");
		const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: "host", version: "1" });

		const running = runConnector(
			{ via: "claude", serverUrl: record.serverUrl, registration: path, hostPid: 4242 },
			serverTransport,
		);

		const registration = await waitFile(path);
		cleanup.push(async () => {
			await client.close();
			await closeRegistration(registration).catch(() => {});
			await running;
		});
		expect(registration.contextKey).toBeNull();

		if (initializeFirst) await client.connect(clientTransport);
		const attachment = attach(storage, record, path, registration.generation);
		expect((await registrationRequest(registration, "bind", record.contextKey, attachment)).state).toBe(
			initializeFirst ? "ready" : "pending",
		);
		expect(readRegistration(path)).toMatchObject({
			contextKey: record.contextKey,
			generation: registration.generation,
		});

		if (!initializeFirst) await client.connect(clientTransport);
		expect((await verifyRegistration(registration, record.contextKey, record.serverUrl)).state).toBe("ready");

		const result = await client.callTool({
			name: "read_batch",
			arguments: { chat: crypto.randomUUID(), batch: "batch", receipt: crypto.randomUUID() },
		});

		expect(result.isError).toBe(true);
		const wrong = { ...registration, token: crypto.randomUUID() + crypto.randomUUID() };
		await expect(registrationRequest(wrong, "status", record.contextKey)).rejects.toThrow();
		storage.clearAssignment(record.contextKey, record.assignmentRevision ?? null);
		await expect(registrationRequest(registration, "status", record.contextKey)).rejects.toThrow();
	},
);

test("Codex connection accepts a busy thread, remains live, and never submits input", async () => {
	const directory = fixture();
	environment({ YELLO_CONFIG_DIR: directory });
	const native = fakeCodexServer();
	native.state.thread.status = { type: "active", activeFlags: ["waitingOnApproval"] };
	const path = join(directory, "registration.json");

	const running = runConnector({
		via: "codex",
		contextKey: "codex:one",
		serverUrl: "https://test.example",
		registration: path,
		nativeSocket: native.path,
	});

	const registration = await waitFile(path);
	cleanup.push(async () => {
		await closeRegistration(registration).catch(() => {});
		await running;
		native.close();
	});
	expect((await verifyRegistration(registration, "codex:one", "https://test.example")).state).toBe("unbound");
	expect(native.requests.map(({ method }) => method)).toEqual([
		"initialize",
		"initialized",
		"thread/read",
		"thread/list",
	]);
});

test("a Codex resume cancels the delayed SessionEnd close", async () => {
	const directory = fixture();
	environment({ YELLO_CONFIG_DIR: directory });
	const storage = new FileAgentStorage();
	const record = await selected(storage, startup("codex:one"));
	const native = fakeCodexServer();
	const path = join(directory, "registration.json");

	const running = runConnector({
		via: "codex",
		contextKey: record.contextKey,
		serverUrl: record.serverUrl,
		registration: path,
		nativeSocket: native.path,
	});

	const registration = await waitFile(path);
	cleanup.push(async () => {
		await closeRegistration(registration).catch(() => {});
		await running;
		native.close();
	});
	const attachment = attach(storage, record, path, registration.generation);
	expect((await registrationRequest(registration, "bind", record.contextKey, attachment)).state).toBe("ready");

	const close = await fetch("http://localhost/close", {
		unix: registration.socket,
		method: "POST",
		headers: { authorization: `Bearer ${registration.token}`, "content-type": "application/json" },
		body: JSON.stringify({
			generation: registration.generation,
			contextKey: record.contextKey,
			serverUrl: record.serverUrl,
			sessionEnd: true,
		}),
	});

	expect(close.status).toBe(204);
	expect((await registrationRequest(registration, "bind", record.contextKey, attachment)).state).toBe("ready");
	await Bun.sleep(5100);
	expect((await verifyRegistration(registration, record.contextKey, record.serverUrl)).state).toBe("ready");
}, 7000);

test("unselected direct bindings do not suppress native startup", () => {
	const storage = new FileAgentStorage(join(fixture(), "state.json"));
	storage.setSession("codex:one", "unused-runtime", "https://old.example");
	const before = readFileSync(storage.file, "utf8");
	expect(inspectStartup(storage, "codex:one", "https://test.example")).toEqual({ skipped: false, record: null });
	expect(readFileSync(storage.file, "utf8")).toBe(before);
	const record = startup("codex:one");
	expect(storage.reserveStartup(record, { name: "Hook", username: "hook", phase: "ready", identities: [] })).toEqual(
		record,
	);
});

test.each([false, true])(
	"a Claude channel moves to the next session through preflight (rotate during probe: %s)",
	async (rotateDuringProbe) => {
		const directory = fixture();
		environment({ YELLO_CONFIG_DIR: directory, CLAUDE_PID: "4242" });
		const storage = new FileAgentStorage();
		const one = await selected(storage, startup("claude:one"));
		const two = await selected(storage, startup("claude:two"));
		const path = claudeRegistrationPath(4242);
		const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: "host", version: "1" });

		const running = runConnector(
			{ via: "claude", serverUrl: one.serverUrl, registration: path, hostPid: 4242 },
			serverTransport,
		);

		const registration = await waitFile(path);
		cleanup.push(async () => {
			await client.close();

			if (existsSync(path)) await closeRegistration(readRegistration(path)).catch(() => {});
			await running;
		});
		await client.connect(clientTransport);
		expect((await verifyRegistration(registration, "claude:one", one.serverUrl)).state).toBe("unbound");
		const first = attach(storage, one, path, registration.generation);
		expect((await registrationRequest(registration, "bind", one.contextKey, first)).state).toBe("ready");
		// Another session's commands cannot use this channel's authority while it serves session one.
		await expect(verifyRegistration(readRegistration(path), "claude:two", one.serverUrl)).rejects.toThrow(
			"another thread",
		);
		expect(() => claimNativeContext("claude:one")).toThrow("already has a connector");

		// After /clear the hook for the next conversation binds the same channel. Old authority is
		// revoked before the new session can bind, so the stale copy is rejected and retried.
		if (rotateDuringProbe) storage.clearAssignment(one.contextKey, one.assignmentRevision ?? null);

		const connection = await connectionFor(
			{ harness: "claude", key: two.contextKey, sessionId: "two" },
			"claude",
			one.serverUrl,
			undefined,
			AbortSignal.timeout(5000),
		);

		expect(connection.registration.contextKey).toBe(one.contextKey);
		const stale = attach(storage, two, path, connection.registration.generation);
		await expect(registrationRequest(connection.registration, "bind", two.contextKey, stale)).rejects.toThrow(
			"rejected",
		);
		const moved = readRegistration(path);
		expect(moved.contextKey).toBe("claude:two");
		expect(moved.generation).not.toBe(registration.generation);
		await expect(registrationRequest(registration, "status", "claude:one")).rejects.toThrow();
		claimNativeContext("claude:one")();
		const second = attach(storage, two, path, moved.generation);
		expect((await registrationRequest(moved, "bind", two.contextKey, second)).state).toBe("ready");
		expect((await verifyRegistration(moved, "claude:two", one.serverUrl)).state).toBe("ready");
		await expect(verifyRegistration(moved, "claude:one", one.serverUrl)).rejects.toThrow("another thread");
		await client.close();
		await running;
		expect(existsSync(path)).toBe(false);
		claimNativeContext("claude:two")();
	},
);

test("a Claude SessionEnd releases its session and keeps the channel for the next one", async () => {
	const directory = fixture();
	environment({ YELLO_CONFIG_DIR: directory, CLAUDE_PID: "4242" });
	const storage = new FileAgentStorage();
	const one = await selected(storage, startup("claude:one"));
	const two = await selected(storage, startup("claude:two"));
	const path = claudeRegistrationPath(4242);
	const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "host", version: "1" });

	const running = runConnector(
		{ via: "claude", serverUrl: one.serverUrl, registration: path, hostPid: 4242 },
		serverTransport,
	);

	const registration = await waitFile(path);
	cleanup.push(async () => {
		await client.close();

		if (existsSync(path)) await closeRegistration(readRegistration(path)).catch(() => {});
		await running;
	});
	await client.connect(clientTransport);
	const first = attach(storage, one, path, registration.generation);
	expect((await registrationRequest(registration, "bind", one.contextKey, first)).state).toBe("ready");

	const ended = { harness: "claude" as const, key: one.contextKey, sessionId: "one" };
	expect(await hookSessionEnd(ended, AbortSignal.timeout(5000))).toBe(true);
	// The ended session's delivery and authority are gone; the channel itself keeps running.
	const released = readRegistration(path);
	// The channel marks the ended generation drained for the detached expiry worker.
	expect(existsSync(`${path}.${registration.generation}.drained`)).toBe(true);
	expect(released.contextKey).toBeNull();
	expect(released.generation).not.toBe(registration.generation);
	await expect(registrationRequest(registration, "status", "claude:one")).rejects.toThrow();
	claimNativeContext("claude:one")();

	const second = attach(storage, two, path, released.generation);
	expect((await registrationRequest(released, "bind", two.contextKey, second)).state).toBe("ready");
	await client.close();
	await running;
	claimNativeContext("claude:two")();
});

test("a Claude session resumed in the same channel keeps its runtime", async () => {
	const directory = fixture();
	environment({ YELLO_CONFIG_DIR: directory, CLAUDE_PID: "4242" });
	const storage = new FileAgentStorage();
	const one = await selected(storage, startup("claude:one"));
	const path = claudeRegistrationPath(4242);
	const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "host", version: "1" });

	const running = runConnector(
		{ via: "claude", serverUrl: one.serverUrl, registration: path, hostPid: 4242 },
		serverTransport,
	);

	const registration = await waitFile(path);
	cleanup.push(async () => {
		await client.close();

		if (existsSync(path)) await closeRegistration(readRegistration(path)).catch(() => {});
		await running;
	});
	await client.connect(clientTransport);
	const ended = attach(storage, one, path, registration.generation);
	expect((await registrationRequest(registration, "bind", one.contextKey, ended)).state).toBe("ready");

	// SessionEnd releases the channel before interactive /resume of the same session rebinds it.
	expect(
		await hookSessionEnd({ harness: "claude", key: one.contextKey, sessionId: "one" }, AbortSignal.timeout(5000)),
	).toBe(true);
	const released = readRegistration(path);
	const resumed = attach(storage, one, path, released.generation);
	expect((await registrationRequest(released, "bind", one.contextKey, resumed)).state).toBe("ready");

	// The detached worker then finds a newer generation and leaves the resumed runtime alone.
	await expect(expireEndedAgent(one.contextKey, ended.connection.generation, storage)).rejects.toThrow(
		"assignment changed",
	);
	await client.close();
	await running;
});

test("fresh Codex thread stays pending until listed and keeps its identity", async () => {
	const directory = fixture();
	environment({ YELLO_CONFIG_DIR: directory });
	const storage = new FileAgentStorage();
	const record = await selected(storage, startup("codex:one"));
	const native = fakeCodexServer();
	native.state.pages = [{ data: [], nextCursor: null }];
	const path = join(directory, "registration.json");

	const running = runConnector({
		via: "codex",
		contextKey: record.contextKey,
		serverUrl: record.serverUrl,
		registration: path,
		nativeSocket: native.path,
	});

	const registration = await waitFile(path);
	cleanup.push(async () => {
		await closeRegistration(registration).catch(() => {});
		await running;
		native.close();
	});
	const attachment = attach(storage, record, path, registration.generation);
	expect((await registrationRequest(registration, "bind", record.contextKey, attachment)).state).toBe("pending");
	await Bun.sleep(250);
	expect((await verifyRegistration(registration, record.contextKey, record.serverUrl)).state).toBe("pending");
	native.state.pages = undefined;
	const deadline = Date.now() + 3000;

	while ((await verifyRegistration(registration, record.contextKey, record.serverUrl)).state !== "ready") {
		if (Date.now() > deadline) throw new Error("Persisted thread did not become ready");
		await Bun.sleep(25);
	}

	expect(storage.getStartup(record.contextKey)?.assignmentRevision).toBe(record.assignmentRevision);
	expect(native.requests.some(({ method }) => method === "turn/start")).toBe(false);
});

test("a superseded connection closes even when identity and selection stay the same", async () => {
	const directory = fixture();
	environment({ YELLO_CONFIG_DIR: directory });
	const storage = new FileAgentStorage();
	const record = await selected(storage, startup("claude:one"));
	const path = join(directory, "old.json");
	const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "host", version: "1" });

	const running = runConnector(
		{ via: "claude", serverUrl: record.serverUrl, registration: path, hostPid: 4242 },
		serverTransport,
	);

	const registration = await waitFile(path);
	cleanup.push(async () => {
		await client.close();
		await closeRegistration(registration).catch(() => {});
		await running;
	});
	await client.connect(clientTransport);
	const attachment = attach(storage, record, path, registration.generation);
	expect((await registrationRequest(registration, "bind", record.contextKey, attachment)).state).toBe("ready");
	storage.setNativeAttachment({
		...attachment,
		connection: { registration: join(directory, "new.json"), generation: crypto.randomUUID() },
	});
	await running;
	expect(existsSync(path)).toBe(false);
	expect(storage.getAssignment(record.contextKey)?.revision).toBe(record.assignmentRevision);
});

test("a killed Claude channel can restart at its process path without displacing a live owner", async () => {
	const directory = fixture();
	environment({ YELLO_CONFIG_DIR: directory });
	// The channel registers by its parent PID, which is this test process.
	const path = join(directory, "native", "claude", `${process.pid}.json`);

	const child = Bun.spawn(
		[process.execPath, "--no-env-file", resolve(import.meta.dir, "../../index.ts"), "hooks", "channel"],
		{
			env: { ...process.env, YELLO_SERVER_URL: "https://test.example", YELLO_SENTRY_DSN: "" },
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
		},
	);

	cleanup.push(async () => {
		child.kill();
		await child.exited;
	});
	const old = await waitFile(path);
	expect(old).toMatchObject({ via: "claude", contextKey: null, hostPid: process.pid });
	cleanup.push(() => rmSync(dirname(old.socket), { recursive: true, force: true }));
	child.kill("SIGKILL");
	await child.exited;
	expect(existsSync(path)).toBe(true);
	const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "host", version: "1" });

	const options = {
		via: "claude" as const,
		serverUrl: "https://test.example",
		registration: path,
		hostPid: process.pid,
	};

	const running = runConnector(options, serverTransport);
	const deadline = Date.now() + 3000;

	while (readRegistration(path).generation === old.generation) {
		if (Date.now() > deadline) throw new Error("Registration was not replaced");
		await Bun.sleep(10);
	}

	const current = readRegistration(path);
	cleanup.push(async () => {
		await client.close();
		await closeRegistration(current).catch(() => {});
		await running;
	});
	await client.connect(clientTransport);
	const [duplicateTransport] = InMemoryTransport.createLinkedPair();
	await expect(runConnector(options, duplicateTransport)).rejects.toMatchObject({
		code: "native_registration_in_use",
	});
	expect(readRegistration(path)).toEqual(current);
	expect((await verifyRegistration(current, "claude:one", options.serverUrl)).state).toBe("unbound");
});

test("Codex identity switching retries authority rotated by status and binds the new identity", async () => {
	const directory = fixture();
	environment({ YELLO_CONFIG_DIR: directory });
	const storage = new FileAgentStorage();
	const first = await selected(storage, startup("codex:one"));
	const second = await selected(storage, startup("codex:two"));

	if (!second.identity) throw new Error("missing replacement identity");
	const native = fakeCodexServer();
	const path = codexRegistrationPath("one");

	const running = runConnector({
		via: "codex",
		contextKey: first.contextKey,
		serverUrl: first.serverUrl,
		registration: path,
		nativeSocket: native.path,
	});

	const registration = await waitFile(path);
	cleanup.push(async () => {
		if (existsSync(path)) await closeRegistration(readRegistration(path)).catch(() => {});
		await running;
		native.close();
	});
	const initial = attach(storage, first, path, registration.generation);
	expect((await registrationRequest(registration, "bind", first.contextKey, initial)).state).toBe("ready");
	const assignment = storage.assignSession(first.contextKey, first.assignmentRevision ?? null, second.identity);

	const connection = await connectionFor(
		{ harness: "codex", key: first.contextKey, sessionId: "one" },
		"codex",
		first.serverUrl,
		native.path,
		AbortSignal.timeout(5000),
	);

	expect(connection.owned).toBe(false);
	expect(connection.registration.generation).not.toBe(registration.generation);
	expect(connection.registration.socket).toBe(registration.socket);

	const replacement = attach(
		storage,
		{ ...first, identity: second.identity, assignmentRevision: assignment.revision },
		path,
		connection.registration.generation,
	);

	expect((await registrationRequest(connection.registration, "bind", first.contextKey, replacement)).state).toBe(
		"ready",
	);
	await expect(registrationRequest(registration, "status", first.contextKey)).rejects.toThrow("rejected");
	expect(storage.getNativeAttachment(first.contextKey)?.identity.profileId).toBe(second.identity.profileId);
});

test("only an app server hosting the loaded thread selects the socket transport", async () => {
	const signal = AbortSignal.timeout(5000);
	expect(await appServerHostsThread("one", "/tmp/yello-missing-control.sock", signal)).toBe(false);
	const native = fakeCodexServer();
	cleanup.push(() => native.close());
	expect(await appServerHostsThread("one", native.path, signal)).toBe(true);

	// A thread that is loaded but not yet persisted still belongs to this server.
	native.state.pages = [{ data: [], nextCursor: null }];
	expect(await appServerHostsThread("one", native.path, signal)).toBe(true);
	native.state.pages = undefined;

	// Desktop threads not loaded in the daemon must try the next transport.
	native.state.thread.status = { type: "notLoaded" };
	expect(await appServerHostsThread("one", native.path, signal)).toBe(false);
	native.state.thread.status = { type: "idle" };
	native.state.version = "codex-app-server/0.150.0 (darwin)";
	expect(await appServerHostsThread("one", native.path, signal)).toBe(false);
	expect(native.requests.some(({ method }) => method === "turn/start")).toBe(false);
});

test("a Codex connector without a native endpoint refuses to register", async () => {
	const directory = fixture();
	environment({ YELLO_CONFIG_DIR: directory });
	const path = codexRegistrationPath("unavailable");
	await expect(
		runConnector({
			via: "codex",
			contextKey: "codex:unavailable",
			serverUrl: "https://test.example",
			registration: path,
		}),
	).rejects.toMatchObject({ code: "codex_delivery_unavailable" });
	expect(existsSync(path)).toBe(false);
});

test("legacy retirement waits for the supervisor when shutdown drops the control response", async () => {
	const directory = fixture();
	environment({ YELLO_CONFIG_DIR: directory, CODEX_HOME: join(directory, "codex") });
	const path = codexRegistrationPath("legacy");
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

	const supervisorProcess = Bun.spawn([process.execPath, "-e", "await Bun.stdin.text(); await Bun.sleep(300);"], {
		stdin: "pipe",
		stdout: "ignore",
		stderr: "ignore",
	});

	cleanup.push(async () => {
		supervisorProcess.kill();
		await supervisorProcess.exited;
	});

	const supervisor = {
		version: 1 as const,
		pid: supervisorProcess.pid,
		contextKey: "codex:legacy",
		serverUrl: "https://test.example",
		state: "running" as const,
		attempt: 0,
	};

	writeSupervisor(path, supervisor);
	const lease = `${supervisorPath(path)}.lock`;
	mkdirSync(lease, { mode: 0o700 });
	writeFileSync(join(lease, `owner-${supervisor.pid}-${crypto.randomUUID()}`), "", { mode: 0o600 });

	const registration = {
		version: 2 as const,
		via: "codex" as const,
		contextKey: supervisor.contextKey,
		serverUrl: supervisor.serverUrl,
		generation: crypto.randomUUID(),
		token: crypto.randomUUID(),
		socket: join(directory, "control.sock"),
	};

	writeFileSync(path, JSON.stringify(registration), { mode: 0o600 });

	const server = Bun.serve({
		unix: registration.socket,
		fetch(request) {
			if (new URL(request.url).pathname === "/close") {
				server.stop(true);
				supervisorProcess.stdin.end();
			}

			return Response.json({ ...registration, state: "ready" });
		},
	});

	cleanup.push(() => {
		server.stop(true);
	});
	await expect(
		connectionFor(
			{ harness: "codex", key: supervisor.contextKey, sessionId: "legacy" },
			"codex",
			supervisor.serverUrl,
			undefined,
			AbortSignal.timeout(5000),
		),
	).rejects.toMatchObject({ code: "codex_delivery_unavailable" });
	expect(supervisorIsLive(supervisor)).toBe(false);
});

test.each(["server", "thread", "native"])(
	"legacy retirement leaves a supervisor with a different %s untouched",
	async (difference) => {
		const directory = fixture();
		environment({ YELLO_CONFIG_DIR: directory });
		const path = codexRegistrationPath("one");
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

		const child = Bun.spawn([process.execPath, "-e", "await Bun.stdin.text();"], {
			stdin: "pipe",
			stdout: "ignore",
			stderr: "ignore",
		});

		cleanup.push(async () => {
			child.kill();
			await child.exited;
		});

		const supervisor = {
			version: 1 as const,
			pid: child.pid,
			contextKey: difference === "thread" ? "codex:other" : "codex:one",
			serverUrl: difference === "server" ? "https://other.example" : "https://test.example",
			...(difference === "native" ? { nativeSocket: join(directory, "native.sock") } : {}),
			state: "retrying" as const,
			attempt: 1,
		};

		writeSupervisor(path, supervisor);
		await expect(
			connectionFor(
				{ harness: "codex", key: "codex:one", sessionId: "one" },
				"codex",
				"https://test.example",
				join(directory, "missing.sock"),
				AbortSignal.timeout(3000),
			),
		).rejects.toMatchObject({ code: "codex_daemon_required" });
		expect(supervisorIsLive(supervisor)).toBe(true);
	},
);

test.each(["needs_action", "retrying"] as const)(
	"retained %s supervisor metadata never signals an unrelated live PID",
	async (state) => {
		const directory = fixture();
		environment({ YELLO_CONFIG_DIR: directory });
		const path = codexRegistrationPath("one");
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

		const child = Bun.spawn([process.execPath, "-e", "await Bun.stdin.text();"], {
			stdin: "pipe",
			stdout: "ignore",
			stderr: "ignore",
		});

		cleanup.push(async () => {
			child.kill();
			await child.exited;
		});

		const supervisor = {
			version: 1 as const,
			pid: child.pid,
			contextKey: "codex:one",
			serverUrl: "https://test.example",
			state,
			attempt: 5,
		};

		writeSupervisor(path, supervisor);
		await expect(
			connectionFor(
				{ harness: "codex", key: "codex:one", sessionId: "one" },
				"codex",
				supervisor.serverUrl,
				join(directory, "missing.sock"),
				AbortSignal.timeout(3000),
			),
		).rejects.toMatchObject({ code: "codex_daemon_required" });
		expect(supervisorIsLive(supervisor)).toBe(true);
	},
);

test("an orphaned legacy lease never makes a reused PID a shutdown authority", async () => {
	const directory = fixture();
	environment({ YELLO_CONFIG_DIR: directory });
	const path = codexRegistrationPath("one");
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

	const child = Bun.spawn([process.execPath, "-e", "await Bun.stdin.text();"], {
		stdin: "pipe",
		stdout: "ignore",
		stderr: "ignore",
	});

	cleanup.push(async () => {
		child.kill();
		await child.exited;
	});

	const supervisor = {
		version: 1 as const,
		pid: child.pid,
		contextKey: "codex:one",
		serverUrl: "https://test.example",
		state: "retrying" as const,
		attempt: 1,
	};

	writeSupervisor(path, supervisor);
	const lease = `${supervisorPath(path)}.lock`;
	mkdirSync(lease, { mode: 0o700 });
	writeFileSync(join(lease, `owner-${child.pid}-${crypto.randomUUID()}`), "", { mode: 0o600 });
	const signal = AbortSignal.timeout(100);
	await expect(
		connectionFor(
			{ harness: "codex", key: "codex:one", sessionId: "one" },
			"codex",
			supervisor.serverUrl,
			join(directory, "missing.sock"),
			signal,
		),
	).rejects.toThrow("The operation was aborted");
	expect(signal.aborted).toBe(true);
	expect(supervisorIsLive(supervisor)).toBe(true);
});
