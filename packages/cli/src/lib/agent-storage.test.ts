import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentConnection, generateKeypair, type ProviderConfig } from "@auth/agent";
import { acquireLoginLease, FileAgentStorage, identityKey } from "@/lib/agent-storage";

async function fixtureConnection(agentId: string): Promise<AgentConnection> {
	return {
		agentId,
		hostId: "host-1",
		providerName: "Yello",
		issuer: "https://example.test/api/auth",
		mode: "delegated",
		agentKeypair: await generateKeypair(),
		capabilityGrants: [{ capability: "profile:read", status: "active" }],
		createdAt: Date.now(),
	};
}

const provider: ProviderConfig = {
	version: "1",
	provider_name: "Yello",
	description: "test",
	issuer: "https://example.test/api/auth",
	algorithms: ["EdDSA"],
	modes: ["delegated"],
	approval_methods: ["device_authorization"],
	endpoints: {},
};

const server = "https://example.test";

describe("agent credential storage", () => {
	test("stores identities per handle and server with owner-only modes", async () => {
		const root = mkdtempSync(join(tmpdir(), "yello-agent-state-"));
		const file = join(root, "agent-auth", "state.json");
		try {
			const storage = new FileAgentStorage(file);
			const connection = await fixtureConnection("agent-a");
			await storage.setAgentConnection(connection.agentId, connection);
			await storage.setProviderConfig(provider.issuer, provider);
			storage.setIdentity("tony/parser-x9q2", server, "agent-a", { name: "Parser", kind: "ephemeral" });

			expect(storage.lastSetAgentId).toBe("agent-a");
			expect(storage.getIdentity("tony/parser-x9q2", server)).toMatchObject({
				agentId: "agent-a",
				handle: "tony/parser-x9q2",
				name: "Parser",
				kind: "ephemeral",
			});
			expect(storage.getIdentity("tony/parser-x9q2", "https://other.test")).toBeNull();
			expect(storage.listIdentities(server).map((identity) => identity.handle)).toEqual(["tony/parser-x9q2"]);
			expect(statSync(file).mode & 0o777).toBe(0o600);
			const state = JSON.parse(readFileSync(file, "utf8"));
			expect(state.version).toBe(3);
			expect(Object.keys(state.identities)).toEqual([identityKey("tony/parser-x9q2", server)]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("keeps the same handle independently bound across servers", () => {
		const root = mkdtempSync(join(tmpdir(), "yello-server-identities-"));
		const file = join(root, "agent-auth", "state.json");
		try {
			const storage = new FileAgentStorage(file);
			storage.setIdentity("tony/front-desk", "https://a.example", "agent-a");
			storage.setIdentity("tony/front-desk", "https://b.example", "agent-b");

			expect(storage.getIdentity("tony/front-desk", "https://a.example")?.agentId).toBe("agent-a");
			expect(storage.getIdentity("tony/front-desk", "https://b.example")?.agentId).toBe("agent-b");

			storage.deleteIdentity("tony/front-desk", "https://a.example");
			expect(storage.getIdentity("tony/front-desk", "https://a.example")).toBeNull();
			expect(storage.getIdentity("tony/front-desk", "https://b.example")?.agentId).toBe("agent-b");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("promotes a pending identity to active and aborts it with its connection", async () => {
		const root = mkdtempSync(join(tmpdir(), "yello-pending-identity-"));
		const file = join(root, "agent-auth", "state.json");
		try {
			const storage = new FileAgentStorage(file);
			const candidate = await fixtureConnection("agent-candidate");
			await storage.setAgentConnection(candidate.agentId, candidate);
			const approvalExpiresAt = new Date(Date.now() + 60_000).toISOString();

			storage.stagePendingIdentity("tony/front-desk", server, candidate.agentId, approvalExpiresAt);
			expect(storage.getIdentity("tony/front-desk", server)).toMatchObject({
				agentId: candidate.agentId,
				pending: { approvalExpiresAt },
			});

			storage.setIdentity("tony/front-desk", server, candidate.agentId, { kind: "persistent" });
			expect(storage.getIdentity("tony/front-desk", server)?.pending).toBeUndefined();

			storage.stagePendingIdentity("tony/front-desk", server, candidate.agentId);
			storage.abortPendingIdentity("tony/front-desk", server, candidate.agentId);
			expect(storage.getIdentity("tony/front-desk", server)).toBeNull();
			expect(await storage.getAgentConnection(candidate.agentId)).toBeNull();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("tracks creations without a handle until the profile resolves", async () => {
		const root = mkdtempSync(join(tmpdir(), "yello-pending-creation-"));
		const file = join(root, "agent-auth", "state.json");
		try {
			const storage = new FileAgentStorage(file);
			const connection = await fixtureConnection("agent-new");
			await storage.setAgentConnection(connection.agentId, connection);

			storage.stagePendingCreation("agent-new", server, "2026-01-01T00:10:00.000Z");
			expect(storage.listPendingCreations(server)).toMatchObject([
				{ agentId: "agent-new", approvalExpiresAt: "2026-01-01T00:10:00.000Z" },
			]);
			expect(storage.listPendingCreations("https://other.test")).toEqual([]);

			storage.setIdentity("tony/worker-k7q2", server, "agent-new");
			storage.clearPendingCreation("agent-new", false);
			expect(storage.listPendingCreations(server)).toEqual([]);
			expect(await storage.getAgentConnection("agent-new")).not.toBeNull();

			storage.stagePendingCreation("agent-orphan", server);
			await storage.setAgentConnection("agent-orphan", await fixtureConnection("agent-orphan"));
			storage.clearPendingCreation("agent-orphan", true);
			expect(await storage.getAgentConnection("agent-orphan")).toBeNull();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("deleting a connection forgets every identity that used it", async () => {
		const root = mkdtempSync(join(tmpdir(), "yello-delete-connection-"));
		const file = join(root, "agent-auth", "state.json");
		try {
			const storage = new FileAgentStorage(file);
			const connection = await fixtureConnection("agent-a");
			await storage.setAgentConnection(connection.agentId, connection);
			storage.setIdentity("tony/a", server, "agent-a");
			storage.setIdentity("tony/b", server, "agent-b");

			await storage.deleteAgentConnection("agent-a");
			expect(storage.getIdentity("tony/a", server)).toBeNull();
			expect(storage.getIdentity("tony/b", server)?.agentId).toBe("agent-b");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("rejects a credential store from an earlier version", () => {
		const root = mkdtempSync(join(tmpdir(), "yello-old-store-"));
		const file = join(root, "agent-auth", "state.json");
		try {
			const storage = new FileAgentStorage(file);
			storage.setIdentity("tony/a", server, "agent-a");
			const state = JSON.parse(readFileSync(file, "utf8"));
			writeFileSync(file, `${JSON.stringify({ ...state, version: 2 }, null, 2)}\n`);

			expect(() => storage.getIdentity("tony/a", server)).toThrow("Agent credential store is invalid");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("serializes authorization for one handle without blocking a different handle", () => {
		const root = mkdtempSync(join(tmpdir(), "yello-login-lease-"));
		const previous = process.env.YELLO_CONFIG_DIR;
		process.env.YELLO_CONFIG_DIR = root;
		try {
			const release = acquireLoginLease("tony/one", server);
			expect(() => acquireLoginLease("tony/one", server)).toThrow("already in progress");
			const releaseOther = acquireLoginLease("tony/two", server);
			releaseOther();
			release();
			acquireLoginLease("tony/one", server)();
		} finally {
			if (previous === undefined) delete process.env.YELLO_CONFIG_DIR;
			else process.env.YELLO_CONFIG_DIR = previous;
			rmSync(root, { recursive: true, force: true });
		}
	});
});
