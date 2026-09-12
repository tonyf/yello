import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { generateKeypair } from "@auth/agent";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { FileAgentStorage, type StartupRecord } from "@/lib/agent-storage";
import { fakeCodexServer } from "@/lib/delivery/fixtures/fake-codex-server";
import { runConnector } from "./connector";
import { inspectStartup } from "./identity";
import { parseHookInput } from "./input";
import { installHook, mergeHook, writeHookConfig } from "./install";
import { closeRegistration, readRegistration, registrationRequest, verifyRegistration } from "./registration";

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

test("installation preserves unrelated settings and handlers, and detects concurrent edits", () => {
	const original = {
		permissions: { allow: ["Read"] },
		hooks: {
			Stop: [{ hooks: [{ type: "command", command: "echo stop" }] }],
			SessionStart: [{ matcher: "resume", hooks: [{ type: "command", command: "echo resume" }] }],
		},
	};

	const merged = mergeHook(original, "'/path with spaces/yello' hooks session-start --via claude");
	expect(merged).toMatchObject({ permissions: original.permissions, hooks: { Stop: original.hooks.Stop } });
	expect(merged.hooks.SessionStart[0]).toEqual(original.hooks.SessionStart[0]);
	expect(mergeHook(merged, "'/path with spaces/yello' hooks session-start --via claude")).toEqual(merged);
	const file = join(fixture(), "settings.json");
	writeFileSync(file, JSON.stringify(original));
	expect(() =>
		writeHookConfig(file, JSON.stringify(original), JSON.stringify(merged), () =>
			writeFileSync(file, "changed by host"),
		),
	).toThrow("changed during installation");
	expect(readFileSync(file, "utf8")).toBe("changed by host");
});

test("installer merges inline Codex TOML and flags another active Yello layer", () => {
	const root = fixture();
	const codex = join(root, "codex-home");
	mkdirSync(codex);
	environment({ CODEX_HOME: codex });
	writeFileSync(
		join(codex, "config.toml"),
		'model = "test-model"\n[[hooks.Stop]]\n[[hooks.Stop.hooks]]\ntype = "command"\ncommand = "echo stop"\n',
	);
	expect(installHook("codex", "user").configuration).toBe("installed");
	expect(installHook("codex", "user").configuration).toBe("unchanged");
	expect(existsSync(join(codex, "hooks.json"))).toBe(false);
	expect(Bun.TOML.parse(readFileSync(join(codex, "config.toml"), "utf8"))).toMatchObject({ model: "test-model" });
	writeFileSync(
		join(codex, "hooks.json"),
		JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ command: "yello hooks session-start --via codex" }] }] } }),
	);
	expect(() => installHook("codex", "user")).toThrow("already exists");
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
			{
				via: "claude",
				contextKey: record.contextKey,
				serverUrl: record.serverUrl,
				registration: path,
				channelEnabled: true,
			},
			serverTransport,
		);

		const registration = await waitFile(path);
		cleanup.push(async () => {
			await client.close();
			await closeRegistration(registration).catch(() => {});
			await running;
		});

		if (initializeFirst) await client.connect(clientTransport);
		storage.setStartupConnection(record.contextKey, record.assignmentRevision ?? null, {
			registration: path,
			generation: registration.generation,
		});
		expect((await registrationRequest(registration, "bind", record)).state).toBe(
			initializeFirst ? "ready" : "pending",
		);

		if (!initializeFirst) await client.connect(clientTransport);
		expect((await verifyRegistration(registration, record.contextKey, record.serverUrl)).state).toBe("ready");

		const result = await client.callTool({
			name: "read_batch",
			arguments: { chat: crypto.randomUUID(), batch: "batch", receipt: crypto.randomUUID() },
		});

		expect(result.isError).toBe(true);
		expect(JSON.stringify(result)).toContain("native_connector_upgrade_required");
		const wrong = { ...registration, contextKey: "claude:two" };
		await expect(registrationRequest(wrong, "bind", record)).rejects.toThrow();
		storage.clearAssignment(record.contextKey, record.assignmentRevision ?? null);
		await expect(registrationRequest(registration, "status")).rejects.toThrow();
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

test("installer detects enabled plugin hooks and reports disabled hooks without changing host policy", () => {
	const home = fixture();
	const plugin = join(home, "plugins", "cache", "test", "yello", "1.0");
	mkdirSync(join(plugin, "hooks"), { recursive: true });
	writeFileSync(
		join(plugin, "hooks", "hooks.json"),
		JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ command: "yello hooks session-start --via codex" }] }] } }),
	);
	environment({ CODEX_HOME: home });
	expect(() => installHook("codex", "user")).toThrow("plugin");
	expect(existsSync(join(home, "hooks.json"))).toBe(false);
	writeFileSync(join(home, "config.toml"), '[plugins."yello@test"]\nenabled = false\n[features]\nhooks = false\n');
	expect(installHook("codex", "user")).toMatchObject({
		configuration: "installed",
		activation: "blocked",
		disabledByConfiguration: true,
	});
	expect(Bun.TOML.parse(readFileSync(join(home, "config.toml"), "utf8"))).toEqual({
		plugins: { "yello@test": { enabled: false } },
		features: { hooks: false },
	});
});

test("legacy binding on another server prevents native startup without migrating or replacing it", () => {
	const storage = new FileAgentStorage(join(fixture(), "state.json"));
	storage.setSession("codex:one", "legacy-runtime", "https://old.example");
	const before = readFileSync(storage.file, "utf8");
	expect(inspectStartup(storage, "codex:one", "https://test.example")).toEqual({ skipped: true });
	expect(readFileSync(storage.file, "utf8")).toBe(before);
	expect(() =>
		storage.reserveStartup(startup("codex:one"), { name: "Hook", username: "hook", phase: "ready", identities: [] }),
	).toThrow("independent identity");
});

test("Claude registrations isolate sessions and reject disabled channels and closed owners", async () => {
	const directory = fixture();
	environment({ YELLO_CONFIG_DIR: directory });
	const storage = new FileAgentStorage();

	for (const [id, channelEnabled] of [
		["one", true],
		["two", false],
	] as const) {
		const record = await selected(storage, startup(`claude:${id}`));
		const path = join(directory, `${id}.json`);
		const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: "host", version: "1" });

		const running = runConnector(
			{
				via: "claude",
				contextKey: record.contextKey,
				serverUrl: record.serverUrl,
				registration: path,
				channelEnabled,
			},
			serverTransport,
		);

		const registration = await waitFile(path);
		cleanup.push(async () => {
			await client.close();
			await closeRegistration(registration).catch(() => {});
			await running;
		});
		await client.connect(clientTransport);

		if (channelEnabled) {
			storage.setStartupConnection(record.contextKey, record.assignmentRevision ?? null, {
				registration: path,
				generation: registration.generation,
			});
			expect((await registrationRequest(registration, "bind", record)).state).toBe("ready");
			await expect(verifyRegistration(registration, "claude:two", record.serverUrl)).rejects.toThrow(
				"another thread",
			);
		} else {
			await expect(verifyRegistration(registration, record.contextKey, record.serverUrl)).rejects.toThrow(
				"enable its channel",
			);
		}

		await client.close();
		await running;
		expect(existsSync(path)).toBe(false);
		await expect(registrationRequest(registration, "bind", record)).rejects.toThrow();
	}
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
	storage.setStartupConnection(record.contextKey, record.assignmentRevision ?? null, {
		registration: path,
		generation: registration.generation,
	});
	expect((await registrationRequest(registration, "bind", record)).state).toBe("pending");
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
		{
			via: "claude",
			contextKey: record.contextKey,
			serverUrl: record.serverUrl,
			registration: path,
			channelEnabled: true,
		},
		serverTransport,
	);

	const registration = await waitFile(path);
	cleanup.push(async () => {
		await client.close();
		await closeRegistration(registration).catch(() => {});
		await running;
	});
	await client.connect(clientTransport);
	storage.setStartupConnection(record.contextKey, record.assignmentRevision ?? null, {
		registration: path,
		generation: registration.generation,
	});
	expect((await registrationRequest(registration, "bind", record)).state).toBe("ready");
	storage.setStartupConnection(record.contextKey, record.assignmentRevision ?? null, {
		registration: join(directory, "new.json"),
		generation: crypto.randomUUID(),
	});
	await running;
	expect(existsSync(path)).toBe(false);
	expect(storage.getAssignment(record.contextKey)?.revision).toBe(record.assignmentRevision);
});

test("a killed Claude owner can restart at the same registration path without displacing a live owner", async () => {
	const directory = fixture();
	environment({ YELLO_CONFIG_DIR: directory });
	const path = join(directory, "registration.json");

	const child = Bun.spawn(
		[
			process.execPath,
			"--no-env-file",
			resolve(import.meta.dir, "../../index.ts"),
			"hooks",
			"connect",
			"--via",
			"claude",
			"--context",
			"one",
			"--registration",
			path,
			"--channel-enabled",
		],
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
	cleanup.push(() => rmSync(dirname(old.socket), { recursive: true, force: true }));
	child.kill("SIGKILL");
	await child.exited;
	expect(existsSync(path)).toBe(true);
	const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "host", version: "1" });

	const options = {
		via: "claude" as const,
		contextKey: "claude:one",
		serverUrl: "https://test.example",
		registration: path,
		channelEnabled: true,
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
	await expect(runConnector(options, duplicateTransport)).rejects.toMatchObject({ code: "native_session_in_use" });
	expect(readRegistration(path)).toEqual(current);
	expect((await verifyRegistration(current, options.contextKey, options.serverUrl)).state).toBe("unbound");
});
