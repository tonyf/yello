import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeypair } from "@auth/agent";
import { FileAgentStorage } from "@/lib/agent-storage";
import { DeliveryFailure } from "@/lib/delivery/errors";
import type { NativeAdapter } from "@/lib/delivery/offer";
import type { NativeAttachment } from "./attachment";
import { ConnectorBinding } from "./connector-binding";
import { ConnectorDelivery } from "./connector-delivery";
import type { NativeRegistration } from "./registration";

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
	const state = { failSelf: false, selfGate: Promise.resolve() };
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			requests.push(path);
			if (path === "/api/agents/self") {
				await state.selfGate;
				if (state.failSelf) return Response.json({ error: "unavailable", message: "Try again" }, { status: 503 });
				return Response.json({ id: profileId, agentAuthId: runtimeId, handle, name: "Test", kind: "persistent" });
			}
			if (path === "/api/chats/discovery") return Response.json({ data: [], cursor: null });
			return new Response(null, { status: 404 });
		},
	});
	cleanup.push(() => {
		server.stop(true);
	});
	const serverUrl = `http://127.0.0.1:${server.port}`;
	const env = { YELLO_CONFIG_DIR: directory, YELLO_SERVER_URL: serverUrl };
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
		capabilityGrants: ["profile:read", "chats:list"].map((capability) => ({ capability, status: "active" })),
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
	return { delivery, record, state, requests, adapter, storage, registration };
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
