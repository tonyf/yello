import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { generateKeypair } from "@auth/agent";
import { FileAgentStorage } from "@/lib/agent-storage";
import type { AgentRuntime } from "@/lib/runtime";
import type { DeliveryCoordinator } from "./coordinator";
import { deliveryIdentity, guardDeliveryContext } from "./identity";
import { ipcHandler } from "./runner";

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function fixture() {
	const root = mkdtempSync("/tmp/yello-delivery-identity-");
	roots.push(root);
	const storage = new FileAgentStorage(join(root, "state.json"));
	await storage.setAgentConnection("runtime", {
		agentId: "runtime",
		hostId: "host",
		providerName: "Yello",
		issuer: "https://test.example/api/auth",
		mode: "delegated",
		agentKeypair: await generateKeypair(),
		capabilityGrants: [],
		createdAt: Date.now(),
	});
	storage.setIdentity("alice/one", "runtime", "https://test.example", { profileId: "profile" });

	const runtime = {
		serverUrl: "https://test.example",
		authAgentId: "runtime",
		agent: { id: "profile", handle: "alice/one" },
		assertCurrent() {},
	} as AgentRuntime;

	return { storage, runtime, binding: storage.getIdentity("alice/one", runtime.serverUrl)! };
}

test("native destination guard rejects mismatches and later assignment creation", async () => {
	const { storage, runtime, binding } = await fixture();
	const guard = guardDeliveryContext(runtime, "codex", "thread", storage);
	guard();
	storage.assignSession("codex:thread", null, binding);
	expect(guard).toThrow("assignment changed");
	guardDeliveryContext(runtime, "codex", "thread", storage)();
	expect(() => guardDeliveryContext({ ...runtime, authAgentId: "other" }, "codex", "thread", storage)).toThrow(
		"different identity",
	);
	expect(() => guardDeliveryContext(runtime, "codex", "invalid context!", storage)).toThrow("valid native session ID");
});

test("IPC validates server, profile and runtime before invoking a send", async () => {
	const { runtime } = await fixture();
	let sends = 0;

	const coordinator = {
		chatId: "chat",
		send: () => {
			sends++;

			return { sent: true };
		},
	} as unknown as DeliveryCoordinator;

	const handler = ipcHandler(coordinator, "token", runtime);
	const identity = deliveryIdentity(runtime);

	for (const supplied of [
		undefined,
		{ ...identity, serverUrl: "https://other.example" },
		{ ...identity, agentId: "other" },
		{ ...identity, runtimeId: "other" },
		identity,
	]) {
		const response = await handler(
			new Request("http://localhost/send", {
				method: "POST",
				headers: { authorization: "Bearer token" },
				body: JSON.stringify({
					identity: supplied,
					payload: { chat: "chat", content: "hello", requestId: crypto.randomUUID() },
				}),
			}),
		);

		expect(response.status).toBe(supplied === identity ? 200 : 403);
	}

	expect(sends).toBe(1);
});

test("clearing a native selection stops delivery and blocks restarting with old credentials", async () => {
	const { storage, runtime, binding } = await fixture();
	const selected = storage.assignSession("codex:thread", null, binding);
	const guard = guardDeliveryContext(runtime, "codex", "thread", storage);
	storage.clearAssignment("codex:thread", selected.revision);
	expect(guard).toThrow("assignment changed");
	expect(() => guardDeliveryContext(runtime, "codex", "thread", storage)).toThrow("unselected");
});
