import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { generateKeypair } from "@auth/agent";
import { newDirectionalLayout } from "@yellobook/server/directional-protocol";
import { FileAgentStorage, type StartupRecord } from "@/lib/agent-storage";
import * as currentCli from "@/lib/current-cli";
import { DeliveryFailure } from "@/lib/delivery/errors";
import type { NativeAdapter } from "@/lib/delivery/offer";
import type { NativeAttachment } from "./attachment";
import { attachSelectedSession } from "./attachment-service";
import { refreshBinding } from "./binding-observation";
import { ConnectorBinding, connectorHandler } from "./connector-binding";
import { ConnectorDelivery } from "./connector-delivery";
import { monitorFileChanges } from "./file-change-monitor";
import { readRegistration, type NativeRegistration } from "./registration";
import { rotateRegistration } from "./registration-file";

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

	const state = {
		handle,
		failSelf: false,
		selfGate: Promise.resolve(),
		discovery: [] as Array<{ id: string; agentAId: string; agentBId: string; createdAt: string; participants: [] }>,
	};

	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			requests.push(path);

			if (path === "/api/agents/self") {
				await state.selfGate;

				if (state.failSelf) return Response.json({ error: "unavailable", message: "Try again" }, { status: 503 });

				return Response.json({
					id: profileId,
					agentAuthId: runtimeId,
					handle: state.handle,
					name: "Test",
					kind: "persistent",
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
	const env = { YELLO_CONFIG_DIR: directory, YELLO_SERVER_URL: serverUrl, YELLO_NATIVE_REGISTRATION: "" };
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
		capabilityGrants: ["profile:read", "chats:list", "chats:read"].map((capability) => ({
			capability,
			status: "active",
		})),
		createdAt: Date.now(),
	});
	storage.setIdentity(handle, runtimeId, serverUrl, { profileId, kind: "persistent" });
	const identity = storage.getIdentity(handle, serverUrl)!;
	const contextKey = `codex:${crypto.randomUUID()}`;
	const assignment = storage.assignSession(contextKey, null, identity);
	const path = join(directory, "registration.json");

	const registration: NativeRegistration = {
		version: 1,
		protocolVersion: 2,
		via: "codex",
		contextKey,
		serverUrl,
		generation: crypto.randomUUID(),
		socket: join(directory, "control.sock"),
		token: crypto.randomUUID(),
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

	const delivery = new ConnectorDelivery(storage, registration, path, binding, adapter);
	cleanup.push(() => delivery.close());

	return { delivery, record, state, requests, adapter, storage, registration, binding };
}

test("failed initialization retries in the same generation and duplicate binds stay coalesced", async () => {
	const f = await fixture();
	f.state.failSelf = true;
	f.delivery.bind(f.record);
	await until(() => f.delivery.state().state === "needs_action");
	expect(f.delivery.state().code).toBe("unavailable");
	f.state.failSelf = false;
	const gate = Promise.withResolvers<void>();
	f.state.selfGate = gate.promise;
	f.delivery.bind(f.record);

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

test("rename and rebind rotate authority and generate commands with the new handle", async () => {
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
	await until(() => submissions.some((content) => content.includes(f.record.identity.handle)));
	const originalEpoch = f.delivery.state().diagnostics.epoch;

	let closed = false;

	const handler = connectorHandler(f.registration, f.binding, {
		closed: () => closed,
		initialized: async () => true,
		channelEnabled: true,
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
				rotate: () => rotateRegistration(path, f.registration),
				stop: () => {
					closed = true;
				},
			});

			if (!closed) f.delivery.refresh();
		},
		bound: (record) => f.delivery.bind(record),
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
	expect(submissions.join("\n")).toContain(`--as ${f.state.handle} delivery`);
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
		channelEnabled: true,
		stop() {},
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
				}

				expect(body.generation).toBe(f.registration.generation);
				expect(request.headers.get("authorization")).toBe(`Bearer ${f.registration.token}`);

				return Response.json({ ...f.registration, state: "ready", channelEnabled: true });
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

test("generated native command ignores inherited manual coordinator credentials", async () => {
	const f = await fixture();

	const cli = spyOn(currentCli, "currentCliCommand").mockReturnValue(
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

			return Response.json({ contextKey: f.record.contextKey, chats: [] });
		},
	});

	cleanup.push(() => {
		server.stop(true);
	});

	// Execute the generated command against the CLI entrypoint with stale manual credentials.
	const child = Bun.spawn(["/bin/sh", "-c", `${command} status`], {
		env: {
			...process.env,
			YELLO_DELIVERY_SOCKET: join(resolve(f.registration.socket, ".."), "missing.sock"),
			YELLO_DELIVERY_TOKEN: "stale-token",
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
				return Response.json({ ...f.registration, state: "ready", channelEnabled: true });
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

for (const pending of [false, true]) {
	test(`T03 modern binding drains before legacy mode (preparation pending: ${pending})`, async () => {
		const f = await fixture(),
			gate = Promise.withResolvers<void>();

		if (pending) f.state.selfGate = gate.promise;
		f.delivery.bind(f.record);

		try {
			await until(() =>
				pending ? f.requests.includes("/api/agents/self") : f.delivery.state().state === "running",
			);

			const legacy: StartupRecord = {
				version: 1,
				contextKey: f.record.contextKey,
				serverUrl: f.record.serverUrl,
				attemptId: "legacy",
				phase: "selected",
				expectedRevision: null,
				assignmentRevision: f.record.assignmentRevision,
				identity: f.record.identity,
				connection: f.record.connection,
			};

			const saved = JSON.parse(readFileSync(f.storage.file, "utf8"));
			saved.startups[f.record.contextKey] = legacy;
			writeFileSync(f.storage.file, JSON.stringify(saved), { mode: 0o600 });
			f.binding.bind(legacy);
			f.delivery.bind(legacy);
			expect(f.delivery.state().phase).toBe("draining");
		} finally {
			gate.resolve();
		}

		await until(() => f.delivery.state().phase === "legacy");
		await expect(f.delivery.nativeRequest("read", {})).rejects.toMatchObject({
			code: "native_connector_upgrade_required",
		});
		const calls = f.requests.length;
		await Bun.sleep(150);
		expect(f.requests).toHaveLength(calls);
		f.binding.bind(f.record);
		f.delivery.bind(f.record);
		await until(() => f.delivery.state().state === "running");
		expect(f.requests.filter((path) => path === "/api/agents/self")).toHaveLength(2);
	});
}

for (const path of ["timer", "request"] as const) {
	test(`T04 malformed attachment is contained on the ${path} path without reparsing or rotating`, async () => {
		const f = await fixture();
		f.delivery.bind(f.record);
		await until(() => f.delivery.state().state === "running");
		const saved = JSON.parse(readFileSync(f.storage.file, "utf8"));
		saved.nativeAttachments[f.record.contextKey].version = 999;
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
				channelEnabled: true,
				stop() {},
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
	const bound: Array<StartupRecord | NativeAttachment> = [];

	const handler = connectorHandler(f.registration, f.binding, {
		closed: () => false,
		initialized: async () => true,
		channelEnabled: true,
		stop() {},
		bound: (record) => {
			bound.push(record);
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
