import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { generateKeypair } from "@auth/agent";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { newDirectionalLayout } from "@yellobook/server/directional-protocol";
import { FileAgentStorage } from "@/lib/agent-storage";
import * as currentCli from "@/lib/current-cli";
import { nativeDeliveryStatus } from "@/lib/delivery/client";
import { CodexAdapter } from "@/lib/delivery/codex";
import { CodexDesktopAdapter } from "@/lib/delivery/codex-desktop";
import { DeliveryFailure } from "@/lib/delivery/errors";
import { fakeCodexDesktop } from "@/lib/delivery/fixtures/fake-codex-desktop";
import { fakeCodexServer } from "@/lib/delivery/fixtures/fake-codex-server";
import { deliveryIdentity } from "@/lib/delivery/identity";
import type { NativeAdapter } from "@/lib/delivery/offer";
import { DeliveryStream } from "@/lib/delivery/stream";
import type { NativeAttachment } from "./attachment";
import { attachSelectedSession } from "./attachment-service";
import { refreshBinding } from "./binding-observation";
import { runConnector } from "./connector";
import { ConnectorBinding, connectorHandler } from "./connector-binding";
import { ConnectorDelivery } from "./connector-delivery";
import { monitorFileChanges } from "./file-change-monitor";
import { codexDaemonSocket } from "./native-paths";
import { closeRegistration, registrationRequest } from "./registration";
import { readRegistration, type NativeRegistration } from "./registration";
import { rotatedAuthority, updateRegistration } from "./registration-file";

const cleanup: Array<() => void | Promise<void>> = [];

afterEach(async () => {
	while (cleanup.length) await cleanup.pop()?.();
});

async function until(predicate: () => boolean) {
	const deadline = Date.now() + 3000;

	while (!predicate()) {
		if (Date.now() >= deadline) throw new Error("Condition timed out");
		await Bun.sleep(10);
	}
}

async function fixture() {
	const directory = mkdtempSync(join(tmpdir(), "yello-connector-delivery-"));
	cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
	const profileId = crypto.randomUUID();
	const runtimeId = crypto.randomUUID();
	const handle = "alice/test";
	const requests: string[] = [];
	const updates: Array<{ name?: string; description?: string | null }> = [];

	const state = {
		handle,
		failSelf: false,
		selfGate: Promise.resolve(),
		updateGate: Promise.resolve(),
		updateFailures: 0,
		updateStatus: 503,
		kind: "persistent" as "persistent" | "ephemeral",
		name: "Test",
		description: "Investigating authentication failures and validating the fix",
		discovery: [] as Array<{ id: string; agentAId: string; agentBId: string; createdAt: string; participants: [] }>,
	};

	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			requests.push(path);

			if (path === "/api/agents/self") {
				if (request.method === "PATCH") {
					const update = await request.json();
					updates.push(update);
					await state.updateGate;

					if (state.updateFailures-- > 0)
						return Response.json({ error: "profile_unavailable" }, { status: state.updateStatus });
					Object.assign(state, update);
				}

				await state.selfGate;

				if (state.failSelf) return Response.json({ error: "unavailable", message: "Try again" }, { status: 503 });

				return Response.json({
					id: profileId,
					agentAuthId: runtimeId,
					handle: state.handle,
					name: state.name,
					kind: state.kind,
					description: state.description,
				});
			}

			if (path === "/api/chats/discovery") return Response.json({ data: state.discovery, cursor: null });
			const chat = state.discovery.find((entry) => path === `/api/chats/${entry.id}/delivery`);

			if (chat) {
				const [own, peer] = newDirectionalLayout(chat.id, chat.agentAId, chat.agentBId).directions;

				return Response.json({
					own,
					peer,
					owner: { ownerId: "previous-writer", context: "codex:other", generation: own.generation },
					tail: "1",
					peerTail: "0",
					receipt: null,
					recent: [],
					latestMessagePosition: "0",
				});
			}

			return new Response(null, { status: 404 });
		},
	});

	cleanup.push(() => {
		server.stop(true);
	});
	const serverUrl = `http://127.0.0.1:${server.port}`;

	const env = {
		HOME: directory,
		YELLO_CONFIG_DIR: directory,
		YELLO_SERVER_URL: serverUrl,
		YELLO_NATIVE_REGISTRATION: "",
	};

	const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
	Object.assign(process.env, env);
	cleanup.push(() => {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});
	const storage = new FileAgentStorage();
	await storage.setAgentConnection(runtimeId, {
		agentId: runtimeId,
		hostId: "host",
		issuer: `${serverUrl}/api/auth`,
		providerName: "Yello",
		mode: "delegated",
		agentKeypair: await generateKeypair(),
		capabilityGrants: ["profile:read", "profile:update", "chats:list", "chats:read"].map((capability) => ({
			capability,
			status: "active",
		})),
		createdAt: Date.now(),
	});
	storage.setIdentity(handle, runtimeId, serverUrl, { profileId, kind: "persistent" });
	const identity = storage.getIdentity(handle, serverUrl)!;
	const contextKey = `codex:${crypto.randomUUID()}`;
	const assignment = storage.assignSession(contextKey, null, identity);
	// Codex connections live at the thread's deterministic registration path.
	const path = join(directory, "native", "codex", `${contextKey.slice(6)}.json`);
	mkdirSync(join(directory, "native", "codex"), { recursive: true, mode: 0o700 });

	const registration: NativeRegistration = {
		version: 2,
		via: "codex",
		contextKey,
		serverUrl,
		generation: crypto.randomUUID(),
		socket: join(directory, "control.sock"),
		token: crypto.randomUUID(),
		nativeSocket: resolve(codexDaemonSocket()),
	};

	const record: NativeAttachment = {
		version: 1,
		kind: "native-attachment",
		contextKey,
		serverUrl,
		identity: { ...identity, profileId },
		assignmentRevision: assignment.revision,
		connection: { registration: path, generation: registration.generation },
	};

	storage.setNativeAttachment(record);
	storage.initializeDeliveryPreference({ contextKey, serverUrl, profileId }, "persistent", assignment.revision);
	const binding = new ConnectorBinding(storage, registration, path);
	binding.bind(record);

	const adapter: NativeAdapter = {
		via: "codex",
		ready: async () => true,
		submit: async () => ({ kind: "success" }),
		close: async () => {},
	};

	const delivery = new ConnectorDelivery(storage, registration, binding, adapter);
	cleanup.push(() => delivery.close());

	return { directory, delivery, record, state, requests, updates, adapter, storage, registration, binding };
}

test("SessionEnd leaves a window for an archive event; an explicit close stops immediately", async () => {
	const f = await fixture();
	let stopped = 0;
	let sessionEnded = 0;

	const handler = connectorHandler(f.registration, f.binding, {
		closed: () => false,
		initialized: async () => true,
		stop: () => stopped++,
		sessionEnd: () => {
			sessionEnded++;
		},
		bind: () => {},
	});

	const close = (sessionEnd?: boolean) =>
		handler(
			new Request("http://localhost/close", {
				method: "POST",
				headers: { authorization: `Bearer ${f.registration.token}` },
				body: JSON.stringify({
					generation: f.registration.generation,
					contextKey: f.registration.contextKey,
					serverUrl: f.registration.serverUrl,
					sessionEnd,
				}),
			}),
		);

	expect((await close(true)).status).toBe(204);
	expect([sessionEnded, stopped]).toEqual([1, 0]);
	expect((await close()).status).toBe(204);
	expect([sessionEnded, stopped]).toEqual([1, 1]);
});

async function codexProfileFixture(kind: "ephemeral" | "persistent" = "ephemeral") {
	const f = await fixture();
	f.state.kind = kind;
	const native = fakeCodexServer(f.record.contextKey.slice(6));
	const adapter = CodexAdapter.forSocket(native.state.thread.id, native.path);
	const delivery = new ConnectorDelivery(f.storage, f.registration, f.binding, adapter);
	cleanup.push(async () => {
		await delivery.close();
		await adapter.close();
		native.close();
	});

	return { ...f, native, adapter, delivery };
}

async function desktopProfileFixture(kind: "ephemeral" | "persistent" = "ephemeral") {
	const f = await fixture();
	f.state.kind = kind;
	const native = await fakeCodexDesktop(f.record.contextKey.slice(6));
	const adapter = CodexDesktopAdapter.forSocket(native.state.thread.id, native.path);
	const delivery = new ConnectorDelivery(f.storage, f.registration, f.binding, adapter);
	cleanup.push(async () => {
		await delivery.close();
		await adapter.close();
		await native.close();
	});

	return { ...f, native, adapter, delivery };
}

test.each(["ephemeral", "persistent"] as const)(
	"desktop title events respect %s profile ownership and preserve descriptions",
	async (kind) => {
		const f = await desktopProfileFixture(kind);
		f.native.state.thread.title = "Initial desktop task";
		await f.adapter.attach();
		f.delivery.bind(f.record);
		await until(() =>
			kind === "ephemeral" ? f.state.name === "Initial desktop task" : f.delivery.state().state === "running",
		);
		f.native.rename("Current desktop task");

		if (kind === "ephemeral") await until(() => f.state.name === "Current desktop task");
		else await f.adapter.ready(0);
		expect(f.updates).toEqual(
			kind === "ephemeral" ? [{ name: "Initial desktop task" }, { name: "Current desktop task" }] : [],
		);
		expect(f.state.description).toBe("Investigating authentication failures and validating the fix");
		// Once promoted, the profile's own name takes precedence over subsequent desktop titles.
		f.state.kind = "persistent";
		f.state.name = "Release coordinator";
		f.native.rename("Next task");
		await f.adapter.ready(0);
		await until(() => f.delivery.state().profile?.state !== "updating");
		expect(f.state.name).toBe("Release coordinator");
	},
);

test("desktop reset cancels a pending profile read and subsequent title events", async () => {
	const f = await desktopProfileFixture();
	f.native.state.thread.title = "Initial desktop task";
	await f.adapter.attach();
	f.delivery.bind(f.record);
	await until(() => f.state.name === "Initial desktop task");
	await until(() => f.delivery.state().profile?.state === "idle");
	const gate = Promise.withResolvers<void>();
	f.state.selfGate = gate.promise;
	const requests = f.requests.length;
	f.native.rename("Obsolete title");
	await until(() => f.requests.length > requests && f.delivery.state().profile?.state === "updating");
	f.delivery.reset();
	f.binding.clear();
	gate.resolve();
	await until(() => f.delivery.state().phase === "unbound");
	f.native.rename("Unbound title");
	await f.adapter.ready(0);
	expect(f.updates).toEqual([{ name: "Initial desktop task" }]);
});

test("Codex initial title and name events update the ephemeral name without touching its summary", async () => {
	const f = await codexProfileFixture();
	f.native.state.thread.name = "Fix authentication";
	await f.adapter.attach();
	f.delivery.bind(f.record);
	await until(() => f.state.name === "Fix authentication");
	f.native.notify("thread/name/updated", { threadId: f.native.state.thread.id, threadName: "Verify authentication" });
	await until(() => f.state.name === "Verify authentication");
	expect(f.updates).toEqual([{ name: "Fix authentication" }, { name: "Verify authentication" }]);
	expect(f.state.description).toBe("Investigating authentication failures and validating the fix");
});

test("persistent names stay owned by their profile and missing native names do not erase metadata", async () => {
	for (const kind of ["persistent", "ephemeral"] as const) {
		const f = await codexProfileFixture(kind);
		f.native.state.thread.name = kind === "persistent" ? "Thread-specific work" : null;
		await f.adapter.attach();
		f.delivery.bind(f.record);
		await until(() => f.delivery.state().state === "running");
		f.native.notify("thread/name/updated", {
			threadId: f.native.state.thread.id,
			...(kind === "persistent" ? { threadName: "New task" } : {}),
		});
		// A later request drains prior notifications on the same transport.
		await f.adapter.ready(0);
		expect(f.updates).toEqual([]);
		expect(f.state.name).toBe("Test");
	}
});

test("name sync serializes writes and coalesces rapid changes to the latest title", async () => {
	const f = await codexProfileFixture();
	const gate = Promise.withResolvers<void>();
	f.state.updateGate = gate.promise;
	f.native.state.thread.name = "Initial work";
	await f.adapter.attach();
	f.delivery.bind(f.record);
	await until(() => f.updates.length === 1);

	for (const threadName of ["Intermediate work", "Current work"])
		f.native.notify("thread/name/updated", { threadId: f.native.state.thread.id, threadName });
	await until(() => f.adapter.threadName === "Current work");
	expect(f.updates).toHaveLength(1);
	gate.resolve();
	await until(() => f.state.name === "Current work");
	expect(f.updates).toEqual([{ name: "Initial work" }, { name: "Current work" }]);
	// Repeated events do not rewrite the same name.
	f.native.state.thread.name = "Current work";
	f.native.notify("thread/name/updated", { threadId: f.native.state.thread.id, threadName: "Current work" });
	await f.adapter.ready(0);
	expect(f.updates).toHaveLength(2);
});

test("transient profile failure retries while delivery stays active", async () => {
	const f = await codexProfileFixture();
	f.state.updateFailures = 1;
	f.native.state.thread.name = "Recovered title";
	await f.adapter.attach();
	f.delivery.bind(f.record);
	await until(() => f.updates.length === 1);
	expect(f.delivery.state().state).toBe("running");
	await until(() => f.state.name === "Recovered title");
	expect(f.updates).toEqual([{ name: "Recovered title" }, { name: "Recovered title" }]);
});

test("binding replacement stops profile retries and future events", async () => {
	const f = await codexProfileFixture();
	f.state.updateFailures = 100;
	f.native.state.thread.name = "Old assignment";
	await f.adapter.attach();
	f.delivery.bind(f.record);
	await until(() => f.delivery.state().profile?.code === "profile_unavailable");
	f.delivery.reset();
	f.binding.clear();
	await until(() => f.delivery.state().phase === "unbound");
	f.native.state.thread.name = "Different assignment";
	f.native.notify("thread/name/updated", { threadId: f.native.state.thread.id, threadName: "Different assignment" });
	await f.adapter.ready(0);
	expect(f.updates).toEqual([{ name: "Old assignment" }]);
});

test("promoting an active ephemeral profile preserves its persistent name on subsequent title events", async () => {
	const f = await codexProfileFixture();
	f.native.state.thread.name = "Temporary task";
	await f.adapter.attach();
	f.delivery.bind(f.record);
	await until(() => f.state.name === "Temporary task");
	await until(() => f.delivery.state().profile?.state === "idle");
	f.state.kind = "persistent";
	f.state.name = "Release coordinator";
	const reads = f.requests.length;
	f.native.notify("thread/name/updated", { threadId: f.native.state.thread.id, threadName: "A different task" });
	await until(() => f.requests.length > reads && f.delivery.state().profile?.state === "idle");
	expect(f.updates).toEqual([{ name: "Temporary task" }]);
	expect(f.state.name).toBe("Release coordinator");
});

test("a rejected profile update is inspectable and does not stop delivery or keep retrying the same title", async () => {
	const f = await codexProfileFixture();
	f.state.updateFailures = 1;
	f.state.updateStatus = 403;
	f.native.state.thread.name = "Rejected name";
	await f.adapter.attach();
	f.delivery.bind(f.record);
	await until(() => f.delivery.state().profile?.state === "needs_action");
	expect(f.delivery.state()).toMatchObject({ state: "running", profile: { code: "profile_unavailable" } });
	f.native.notify("thread/name/updated", { threadId: f.native.state.thread.id, threadName: "Rejected name" });
	await f.adapter.ready(0);
	expect(f.updates).toEqual([{ name: "Rejected name" }]);
	f.native.notify("thread/name/updated", { threadId: f.native.state.thread.id, threadName: "Accepted name" });
	await until(() => f.state.name === "Accepted name");
	expect(f.updates).toEqual([{ name: "Rejected name" }, { name: "Accepted name" }]);
});

test("failed initialization retries in the same generation and duplicate binds stay coalesced", async () => {
	const f = await fixture();
	f.state.failSelf = true;
	f.delivery.bind(f.record);
	await until(() => f.delivery.state().state === "retrying");
	expect(f.delivery.state().code).toBe("unavailable");
	f.state.failSelf = false;
	const gate = Promise.withResolvers<void>();
	f.state.selfGate = gate.promise;
	// No second bind or session resume is needed to recover.

	try {
		await until(() => f.requests.filter((path) => path === "/api/agents/self").length === 2);
		f.delivery.bind(f.record);
		f.delivery.bind(f.record);
		expect(f.delivery.state().state).toBe("pending");
	} finally {
		gate.resolve();
	}

	await until(() => f.delivery.state().state === "running");
	f.delivery.bind(f.record);
	await Bun.sleep(100);
	expect(f.requests.filter((path) => path === "/api/agents/self")).toHaveLength(2);
	expect(f.storage.getNativeAttachment(f.record.contextKey)?.connection.generation).toBe(f.registration.generation);
});

test("rename and rebind rotate authority and keep commands session scoped", async () => {
	const f = await fixture();
	const path = f.record.connection.registration;
	writeFileSync(path, JSON.stringify(f.registration), { mode: 0o600 });
	const originalRegistration = { ...f.registration };
	const submissions: string[] = [];
	f.adapter.submit = async (input) => {
		submissions.push(input.content);

		return { kind: "success" };
	};

	f.state.discovery.push({
		id: crypto.randomUUID(),
		agentAId: f.record.identity.profileId,
		agentBId: crypto.randomUUID(),
		createdAt: "",
		participants: [],
	});

	const preference = f.storage.getDeliveryPreference({
		contextKey: f.record.contextKey,
		serverUrl: f.record.serverUrl,
		profileId: f.record.identity.profileId,
	});

	if (!preference) throw new Error("Missing fixture preference");
	f.storage.updateDeliveryPreference(preference, f.record.assignmentRevision, preference.revision, {
		selection: { mode: "all" },
		paused: false,
		questionOffered: true,
	});
	f.delivery.bind(f.record);
	await until(() => submissions.some((content) => content.includes(" inspect --chat ")));
	const originalEpoch = f.delivery.state().diagnostics.epoch;

	let closed = false;

	const handler = connectorHandler(f.registration, f.binding, {
		closed: () => closed,
		initialized: async () => true,
		stop: () => {
			closed = true;
		},
		// Exercise the binding observation and rotation used by NativeConnector.refresh.
		refresh: () => {
			refreshBinding({
				owned: () => readRegistration(path).generation === f.registration.generation,
				observe: () => f.binding.observe(),
				invalidate: (error) => f.delivery.invalidate(error),
				clear: () => f.binding.clear(),
				rotate: () => updateRegistration(path, f.registration, rotatedAuthority()),
				stop: () => {
					closed = true;
				},
			});

			if (!closed) f.delivery.refresh();
		},
		bind: (record) => {
			if (!record) throw new Error("Missing attachment");
			f.binding.publish(record);
			f.delivery.bind(record);
		},
		deliveryState: () => f.delivery.state(),
	});

	const bindStatuses: number[] = [];

	const server = Bun.serve({
		unix: f.registration.socket,
		async fetch(request) {
			const response = await handler(request);

			if (new URL(request.url).pathname === "/bind") bindStatuses.push(response.status);

			return response;
		},
	});

	cleanup.push(() => {
		server.stop(true);
	});

	f.state.handle = "alice/renamed";
	f.storage.refreshIdentity(
		{ kind: "agent-session", key: `identity:${f.record.identity.handle}`, source: "hook" },
		f.record.serverUrl,
		f.record.identity,
		{ handle: f.state.handle, profileId: f.record.identity.profileId, kind: "persistent" },
	);
	expect(f.storage.getIdentity(f.record.identity.handle, f.record.serverUrl)).toBeNull();
	expect(f.storage.getIdentity(f.state.handle, f.record.serverUrl)).toMatchObject({
		profileId: f.record.identity.profileId,
		agentId: f.record.identity.agentId,
		assignmentRevision: f.record.identity.assignmentRevision,
	});
	expect(f.storage.getAssignment(f.record.contextKey)?.revision).toBe(f.record.assignmentRevision);
	submissions.length = 0;

	const attached = await attachSelectedSession(
		{ harness: "codex", key: f.record.contextKey, sessionId: f.record.contextKey.slice(6) },
		undefined,
		undefined,
		{ connection: { path, registration: originalRegistration, owned: false }, question: "defer" },
	);

	expect(attached).toMatchObject({ state: "ready", handle: f.state.handle });
	expect(bindStatuses).toEqual([403, 200]);
	expect(closed).toBe(false);
	expect(f.registration.generation).not.toBe(originalRegistration.generation);
	expect(f.registration.socket).toBe(originalRegistration.socket);
	expect(f.storage.getNativeAttachment(f.record.contextKey)).toMatchObject({
		identity: { handle: f.state.handle },
		assignmentRevision: f.record.assignmentRevision,
		connection: { registration: path, generation: f.registration.generation },
	});
	await until(() => submissions.some((content) => content.includes(" inspect --chat ")));
	expect(f.delivery.state().diagnostics.epoch).toBeGreaterThan(originalEpoch);
	expect(submissions.join("\n")).toContain(" delivery inspect --chat ");
	expect(submissions.join("\n")).not.toContain(f.record.identity.handle);
});

test("atomic preference changes refresh the active manager through the file watcher", async () => {
	const f = await fixture();
	f.delivery.bind(f.record);
	await until(() => f.delivery.state().state === "running");
	const refresh = spyOn(f.delivery, "refresh");
	const stop = monitorFileChanges([f.storage.file], () => f.delivery.refresh());

	try {
		const preference = f.storage.getDeliveryPreference({
			contextKey: f.record.contextKey,
			serverUrl: f.record.serverUrl,
			profileId: f.record.identity.profileId,
		});

		if (!preference) throw new Error("Missing fixture preference");
		f.storage.updateDeliveryPreference(preference, f.record.assignmentRevision, preference.revision, {
			selection: { mode: "all" },
			paused: true,
			questionOffered: true,
		});
		await until(() => refresh.mock.calls.length > 0);

		const status = await f.delivery.request(
			"status",
			{},
			{
				serverUrl: f.record.serverUrl,
				agentId: f.record.identity.profileId,
				runtimeId: f.record.identity.agentId,
			},
		);

		expect(status).toMatchObject({ preference: { selection: { mode: "all" }, paused: true } });
	} finally {
		stop();
		refresh.mockRestore();
	}
});

test("canceled authenticated HTTP commands cannot start provisional chat lookups", async () => {
	const f = await fixture();
	f.delivery.bind(f.record);
	await until(() => f.delivery.state().state === "running");

	const handler = connectorHandler(f.registration, f.binding, {
		closed: () => false,
		initialized: async () => true,
		stop() {},
		bind: (record) => f.binding.bind(record),
		request: (action, payload, identity, signal) => f.delivery.request(action, payload, identity, signal),
	});

	const controller = new AbortController();
	controller.abort();
	const chat = crypto.randomUUID();

	const response = await handler(
		new Request("http://localhost/delivery/send", {
			method: "POST",
			headers: { authorization: `Bearer ${f.registration.token}` },
			signal: controller.signal,
			body: JSON.stringify({
				...f.registration,
				identity: {
					serverUrl: f.record.serverUrl,
					agentId: f.record.identity.profileId,
					runtimeId: f.record.identity.agentId,
				},
				payload: { chat, content: "expired", requestId: crypto.randomUUID() },
			}),
		}),
	);

	expect(await response.json()).toMatchObject({ error: "delivery_suspended" });
	await Bun.sleep(100);
	expect(f.requests).not.toContain(`/api/chats/${chat}/delivery`);
});

test("rebinding retries a failed manager in the same generation", async () => {
	const f = await fixture();
	const gate = Promise.withResolvers<void>();
	let checks = 0;
	f.adapter.ready = async () => {
		checks++;

		if (checks === 1) throw new DeliveryFailure("Native unavailable", "codex_rejected", "stop");
		await gate.promise;

		return true;
	};

	f.delivery.bind(f.record);
	await until(() => f.delivery.state().state === "needs_action");
	f.delivery.bind(f.record);

	try {
		await until(() => checks === 2);
		expect(f.delivery.state().state).toBe("running");
		f.delivery.bind(f.record);
		expect(checks).toBe(2);
	} finally {
		gate.resolve();
	}

	expect(f.requests.filter((path) => path === "/api/agents/self")).toHaveLength(2);
});

for (const rotation of ["same_host", "other_context", "changed_assignment", "unchanged"] as const) {
	test(`attachment handles rejected binds with ${rotation} authority`, async () => {
		const f = await fixture();
		const path = f.record.connection.registration;
		writeFileSync(path, JSON.stringify(f.registration), { mode: 0o600 });
		let binds = 0;

		const server = Bun.serve({
			unix: f.registration.socket,
			async fetch(request) {
				const body = (await request.json()) as { generation: string; payload: NativeAttachment };

				if (new URL(request.url).pathname === "/bind") {
					binds++;

					if (binds === 1) {
						if (rotation !== "unchanged") {
							f.registration.generation = crypto.randomUUID();
							f.registration.token = crypto.randomUUID();

							if (rotation === "other_context") f.registration.contextKey = "codex:other";

							if (rotation === "changed_assignment") {
								const assignment = f.storage.getAssignment(f.record.contextKey)!;
								f.storage.clearAssignment(f.record.contextKey, assignment.revision);
							}

							writeFileSync(path, JSON.stringify(f.registration), { mode: 0o600 });
						}

						return new Response(null, { status: 403 });
					}

					expect(body.payload.connection.generation).toBe(f.registration.generation);
					f.storage.setNativeAttachment(body.payload);
				}

				expect(body.generation).toBe(f.registration.generation);
				expect(request.headers.get("authorization")).toBe(`Bearer ${f.registration.token}`);

				return Response.json({ ...f.registration, state: "ready" });
			},
		});

		cleanup.push(() => {
			server.stop(true);
		});

		const attaching = attachSelectedSession({
			harness: "codex",
			key: f.record.contextKey,
			sessionId: f.record.contextKey.slice(6),
		});

		if (rotation === "same_host") {
			expect(await attaching).toMatchObject({ state: "ready", askDelivery: true });
			expect(binds).toBe(2);
			expect(f.storage.getNativeAttachment(f.record.contextKey)?.connection.generation).toBe(
				f.registration.generation,
			);
		} else {
			await expect(attaching).rejects.toMatchObject({
				code:
					rotation === "other_context"
						? "native_binding_mismatch"
						: rotation === "changed_assignment"
							? "assignment_changed"
							: "native_binding_rejected",
			});
			expect(binds).toBe(1);
		}
	});
}

test("generated short native command routes through the configured session", async () => {
	const f = await fixture();

	const cli = spyOn(currentCli, "nativeCliCommand").mockReturnValue(
		currentCli.currentCliCommand(process.execPath, resolve(import.meta.dir, "../../index.ts")),
	);

	cleanup.push(() => {
		cli.mockRestore();
	});
	const submissions: string[] = [];
	f.adapter.submit = async (input) => {
		submissions.push(input.content);

		return { kind: "success" };
	};

	f.delivery.bind(f.record);
	const chatId = crypto.randomUUID();
	f.state.discovery.push({
		id: chatId,
		agentAId: f.record.identity.profileId,
		agentBId: crypto.randomUUID(),
		createdAt: "",
		participants: [],
	});

	const preference = f.storage.getDeliveryPreference({
		contextKey: f.record.contextKey,
		serverUrl: f.record.serverUrl,
		profileId: f.record.identity.profileId,
	})!;

	f.storage.updateDeliveryPreference(preference, f.record.assignmentRevision, preference.revision, {
		selection: { mode: "all" },
		paused: false,
		questionOffered: true,
	});
	await until(() => submissions.some((content) => content.includes(" inspect --chat ")));

	const command = submissions
		.find((content) => content.includes(" inspect --chat "))!
		.match(/Run (.+?) inspect --chat/)![1]!;

	writeFileSync(f.record.connection.registration, JSON.stringify(f.registration), { mode: 0o600 });
	let received = "";

	const server = Bun.serve({
		unix: f.registration.socket,
		async fetch(request) {
			received = new URL(request.url).pathname;
			expect(request.headers.get("authorization")).toBe(`Bearer ${f.registration.token}`);
			expect((await request.json()).payload).toEqual({ chat: chatId, offset: 0 });

			return Response.json({ contextKey: f.record.contextKey, chats: [] });
		},
	});

	cleanup.push(() => {
		server.stop(true);
	});

	const child = Bun.spawn(["/bin/sh", "-c", `${command} status --no-pretty --chat ${chatId}`], {
		env: {
			...process.env,
			CODEX_THREAD_ID: f.record.contextKey.slice(6),
			CLAUDE_CODE_SESSION_ID: "",
			YELLO_AGENT_SESSION: "",
			YELLO_DELIVERY_SOCKET: "",
			YELLO_DELIVERY_TOKEN: "",
		},
		stdout: "pipe",
		stderr: "pipe",
	});

	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);

	expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
	expect(received).toBe("/delivery/status");
	expect(JSON.parse(stdout).data.contextKey).toBe(f.record.contextKey);
});

for (const pretty of [true, false]) {
	test(`agent use exposes the persistent delivery question with pretty=${pretty}`, async () => {
		const f = await fixture();
		writeFileSync(f.record.connection.registration, JSON.stringify(f.registration), { mode: 0o600 });

		const server = Bun.serve({
			unix: f.registration.socket,
			fetch() {
				return Response.json({ ...f.registration, state: "ready" });
			},
		});

		cleanup.push(() => {
			server.stop(true);
		});

		const child = Bun.spawn(
			[
				process.execPath,
				"--no-env-file",
				resolve(import.meta.dir, "../../index.ts"),
				"agent",
				"use",
				f.record.identity.handle,
				...(pretty ? ["--pretty"] : ["--no-pretty"]),
			],
			{
				env: {
					...process.env,
					CODEX_THREAD_ID: f.record.contextKey.slice(6),
					CLAUDE_CODE_SESSION_ID: "",
					YELLO_AGENT_SESSION: "",
					YELLO_NATIVE_REGISTRATION: f.record.connection.registration,
					YELLO_SENTRY_DSN: "",
				},
				stdout: "pipe",
				stderr: "pipe",
			},
		);

		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		]);

		expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
		const delivery = pretty ? JSON.parse(stdout.slice(stdout.indexOf("{"))) : JSON.parse(stdout).data.delivery;
		expect(delivery).toMatchObject({
			askDelivery: true,
			choices: ["All chats", "Specific peers", "Not now"],
			delivery: { selection: { mode: "unconfigured" } },
		});
		expect(delivery.question).toContain("Receive messages");
		expect(delivery.instructions).toContain("native question tool");

		const preference = f.storage.getDeliveryPreference({
			contextKey: f.record.contextKey,
			serverUrl: f.record.serverUrl,
			profileId: f.record.identity.profileId,
		})!;

		expect(preference.questionOffered).toBe(true);
		expect(delivery.delivery.revision).toBe(preference.revision);
		expect(delivery.delivery.assignmentRevision).toBe(f.storage.getAssignment(f.record.contextKey)!.revision);
	});
}

for (const path of ["timer", "request"] as const) {
	test(`T04 malformed attachment is contained on the ${path} path without reparsing or rotating`, async () => {
		const f = await fixture();
		f.delivery.bind(f.record);
		await until(() => f.delivery.state().state === "running");
		const saved = JSON.parse(readFileSync(f.storage.file, "utf8"));
		saved.agent.nativeAttachments[f.record.contextKey].version = 999;
		writeFileSync(f.storage.file, JSON.stringify(saved), { mode: 0o600 });

		let rotations = 0,
			stops = 0;

		const observe = spyOn(f.storage, "getNativeAttachment");
		cleanup.push(() => {
			observe.mockRestore();
		});

		const refresh = () =>
			refreshBinding({
				owned: () => true,
				observe: () => f.binding.observe(),
				invalidate: (error) => f.delivery.invalidate(error),
				clear: () => f.binding.clear(),
				rotate: () => {
					rotations++;
				},
				stop: () => {
					stops++;
				},
			});

		if (path === "timer") expect(refresh).not.toThrow();
		else {
			const handler = connectorHandler(f.registration, f.binding, {
				closed: () => false,
				initialized: async () => true,
				stop() {},
				bind: (record) => f.binding.bind(record),
				refresh,
				deliveryState: () => f.delivery.state(),
			});

			const response = await handler(
				new Request("http://localhost/status", {
					method: "POST",
					headers: { authorization: `Bearer ${f.registration.token}` },
					body: JSON.stringify(f.registration),
				}),
			);

			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({ state: "unbound" });
		}

		await until(() => f.delivery.state().state === "needs_action");

		for (let i = 0; i < 10; i++) refresh();
		expect(observe).toHaveBeenCalledTimes(1);
		expect(rotations).toBe(0);
		expect(stops).toBe(0);
		await expect(f.delivery.nativeRequest("read", {})).rejects.toThrow();
	});
}

test("T04 unreadable or replaced registration evidence only closes the owner", () => {
	for (const owned of [
		() => false,
		() => {
			throw new Error("unreadable registration");
		},
	]) {
		const calls: string[] = [];
		expect(() =>
			refreshBinding({
				owned,
				observe: () => {
					calls.push("observe");

					return { kind: "current" };
				},
				invalidate: () => {
					calls.push("invalidate");
				},
				clear: () => {
					calls.push("clear");
				},
				rotate: () => {
					calls.push("rotate");
				},
				stop: () => {
					calls.push("stop");
				},
			}),
		).not.toThrow();
		expect(calls).toEqual(["stop"]);
	}
});

test("binding parses native payloads before invoking the connector", async () => {
	const f = await fixture();
	const bound: NativeAttachment[] = [];

	const handler = connectorHandler(f.registration, f.binding, {
		closed: () => false,
		initialized: async () => true,
		stop() {},
		bind: (record) => {
			if (record) bound.push(record);
		},
	});

	for (const payload of [null, [], { ...f.record, identity: { ...f.record.identity, profileId: 42 } }]) {
		const response = await handler(
			new Request("http://localhost/bind", {
				method: "POST",
				headers: { authorization: `Bearer ${f.registration.token}` },
				body: JSON.stringify({ ...f.registration, payload }),
			}),
		);

		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ error: "native_binding_mismatch" });
	}

	expect(bound).toHaveLength(0);

	const response = await handler(
		new Request("http://localhost/bind", {
			method: "POST",
			headers: { authorization: `Bearer ${f.registration.token}` },
			body: JSON.stringify({ ...f.registration, payload: f.record }),
		}),
	);

	expect(response.status).toBe(200);
	expect(bound).toEqual([f.record]);
});

test.each([false, true])(
	"rejected Claude admission preserves the live owner's attachment (moving: %s)",
	async (moving) => {
		const f = await fixture();
		const context = { harness: "claude" as const, key: `claude:${crypto.randomUUID()}`, sessionId: "" };
		context.sessionId = context.key.slice(7);
		f.storage.assignSession(context.key, null, f.record.identity);
		const channels = [];

		for (const hostPid of [4242, 4243]) {
			const path = join(f.directory, `${hostPid}.json`);
			const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
			const client = new Client({ name: "claude-admission", version: "1" });

			const running = runConnector(
				{ via: "claude", serverUrl: f.record.serverUrl, registration: path, hostPid },
				serverTransport,
			);

			cleanup.push(async () => {
				if (existsSync(path)) await closeRegistration(readRegistration(path)).catch(() => {});
				await client.close();
				await running;
			});
			await until(() => existsSync(path));
			await client.connect(clientTransport);
			channels.push({ path, registration: readRegistration(path), owned: false });
		}

		const [first, second] = channels;

		if (!first || !second) throw new Error("Missing test channels");

		const attached = await attachSelectedSession(context, undefined, AbortSignal.timeout(5000), {
			connection: first,
		});

		expect(attached).toMatchObject({ state: "ready" });
		const original = f.storage.getNativeAttachment(context.key);
		const other = { harness: "claude" as const, key: `claude:${crypto.randomUUID()}`, sessionId: "" };
		other.sessionId = other.key.slice(7);

		if (moving) {
			f.storage.assignSession(other.key, null, f.record.identity);
			await attachSelectedSession(other, undefined, AbortSignal.timeout(5000), { connection: second });
			second.registration = readRegistration(second.path);
		}

		const otherAttachment = f.storage.getNativeAttachment(other.key);
		await expect(
			attachSelectedSession(context, undefined, AbortSignal.timeout(5000), { connection: second }),
		).rejects.toMatchObject({ code: "native_binding_rejected" });
		expect(f.storage.getNativeAttachment(context.key)).toEqual(original);
		expect(f.storage.getNativeAttachment(other.key)).toEqual(otherAttachment);
		await Bun.sleep(150);
		expect(await registrationRequest(readRegistration(first.path), "status", context.key)).toMatchObject({
			state: "ready",
			contextKey: context.key,
		});
		expect(readRegistration(second.path).contextKey).toBe(moving ? other.key : null);
	},
);

test("delivery status exposes manager retry health without remote authentication", async () => {
	const f = await fixture();

	const env = {
		CODEX_THREAD_ID: f.record.contextKey.slice(6),
		CLAUDE_CODE_SESSION_ID: "",
		YELLO_AGENT_SESSION: "",
		YELLO_DELIVERY_SOCKET: "",
		YELLO_DELIVERY_TOKEN: "",
	};

	const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
	Object.assign(process.env, env);
	cleanup.push(() => {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});
	writeFileSync(f.record.connection.registration, JSON.stringify(f.registration), { mode: 0o600 });

	const server = Bun.serve({
		unix: f.registration.socket,
		fetch: connectorHandler(f.registration, f.binding, {
			closed: () => false,
			initialized: async () => true,
			stop: () => {},
			bind: (record) => f.binding.bind(record),
			request: (action, payload, identity, signal) => f.delivery.request(action, payload, identity, signal),
			deliveryState: () => f.delivery.state(),
		}),
	});

	cleanup.push(() => server.stop(true));
	f.state.failSelf = true;
	f.delivery.bind(f.record);
	await until(() => f.delivery.state().state === "retrying");
	const requests = f.requests.length;
	const status = await nativeDeliveryStatus({ offset: 0 });
	expect(status.data).toMatchObject({ state: "retrying", code: "unavailable", connection: "ready", attempt: 1 });
	expect(f.requests).toHaveLength(requests);
});

test("stream tickets follow the bound identity and selection, and a pause closes the socket with 4004", async () => {
	const f = await fixture();
	let delivery: ConnectorDelivery;
	const stream = new DeliveryStream(() => delivery.streamContext());
	stream.listen();
	cleanup.push(() => stream.close());
	delivery = new ConnectorDelivery(f.storage, f.registration, f.binding, f.adapter, () => true, stream);
	cleanup.push(() => delivery.close());

	const identity = deliveryIdentity({
		serverUrl: f.record.serverUrl,
		authAgentId: f.record.identity.agentId,
		agent: { id: f.record.identity.profileId },
	});

	// Status and tickets work before any manager runs, but only for the bound identity.
	expect(await delivery.request("stream-status", undefined, identity)).toEqual({
		active: false,
		contextKey: f.record.contextKey,
		pending: 0,
	});
	await expect(
		delivery.request("stream-status", undefined, { ...identity, agentId: crypto.randomUUID() }),
	).rejects.toMatchObject({ code: "delivery_identity_mismatch" });
	// A persistent identity starts unconfigured, which is no place to arm a Monitor.
	await expect(delivery.request("ticket", undefined, identity)).rejects.toMatchObject({ code: "delivery_paused" });

	const target = {
		contextKey: f.record.contextKey,
		serverUrl: f.record.serverUrl,
		profileId: f.record.identity.profileId,
	};

	const initial = f.storage.getDeliveryPreference(target)!;

	const listening = f.storage.updateDeliveryPreference(initial, f.record.assignmentRevision, initial.revision, {
		selection: { mode: "all" },
		paused: false,
		questionOffered: true,
	});

	const ticket = await delivery.request("ticket", undefined, identity);
	expect(ticket).toMatchObject({ contextKey: f.record.contextKey, activeStream: false });
	const { url, protocols } = ticket as { url: string; protocols: string[] };
	const socket = new WebSocket(url, protocols);
	const frames: string[] = [];
	socket.addEventListener("message", (event) => void frames.push(String(event.data)));
	const closed = new Promise<number>((resolve) => socket.addEventListener("close", (event) => resolve(event.code)));
	await new Promise<void>((resolve) => socket.addEventListener("open", () => resolve()));
	await until(() => frames.length === 1);
	expect(frames[0]).toBe(`YELLO ready agent=${f.record.identity.handle} selection=all pending=0`);
	expect(await delivery.request("stream-status", undefined, identity)).toMatchObject({ active: true, pending: 0 });

	delivery.bind(f.record);
	await until(() => delivery.state().state === "running");
	f.storage.updateDeliveryPreference(listening, f.record.assignmentRevision, listening.revision, {
		selection: { mode: "all" },
		paused: true,
		questionOffered: true,
	});
	delivery.refresh();
	expect(await closed).toBe(4004);
	expect(frames.at(-1)).toBe("YELLO close code=4004 reason=selection_paused");
	await expect(delivery.request("ticket", undefined, identity)).rejects.toMatchObject({ code: "delivery_paused" });
});

test("manual status sends only coordinator fields for every output mode", async () => {
	const root = mkdtempSync(join(tmpdir(), "yello-status-payload-"));
	const socket = join(root, "status.sock");
	const payloads: unknown[] = [];

	const server = Bun.serve({
		unix: socket,
		async fetch(request) {
			payloads.push((await request.json()).payload);

			return Response.json({ connection: "ready" });
		},
	});

	try {
		for (const flags of [[], ["--no-pretty"], ["--pretty"]]) {
			const child = Bun.spawn(
				[
					process.execPath,
					"--no-env-file",
					resolve(import.meta.dir, "../../index.ts"),
					"delivery",
					"status",
					...flags,
				],
				{
					env: {
						...process.env,
						YELLO_DELIVERY_SOCKET: socket,
						YELLO_DELIVERY_TOKEN: "test",
						YELLO_SENTRY_DSN: "",
					},
					stdout: "pipe",
					stderr: "pipe",
				},
			);

			const [stdout, stderr, exitCode] = await Promise.all([
				new Response(child.stdout).text(),
				new Response(child.stderr).text(),
				child.exited,
			]);

			expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
			expect(JSON.parse(stdout).data.connection).toBe("ready");
		}

		expect(payloads).toEqual([{ offset: 0 }, { offset: 0 }, { offset: 0 }]);
	} finally {
		server.stop(true);
		rmSync(root, { recursive: true, force: true });
	}
});
