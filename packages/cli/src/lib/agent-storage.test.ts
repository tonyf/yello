import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentConnection, generateKeypair, type ProviderConfig } from "@auth/agent";
import { AttemptStorage, acquireLoginLease, FileAgentStorage, identityKey } from "@/lib/agent-storage";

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

	test("keeps an authorization attempt's connection in memory until it is committed", async () => {
		const root = mkdtempSync(join(tmpdir(), "yello-agent-attempt-"));
		const file = join(root, "agent-auth", "state.json");
		try {
			const storage = new FileAgentStorage(file);
			const attempt = new AttemptStorage(file);
			const connection = await fixtureConnection("agent-attempt");

			await attempt.setAgentConnection(connection.agentId, connection);
			await attempt.setProviderConfig(provider.issuer, provider);

			expect(await attempt.getAgentConnection(connection.agentId)).toEqual(connection);
			expect(await storage.getAgentConnection(connection.agentId)).toBeNull();
			expect(await storage.getProviderConfig(provider.issuer)).toEqual(provider);

			storage.setAuthorizedIdentity("tony/parser", server, connection, {
				name: "Parser",
				kind: "ephemeral",
			});

			expect(await storage.getAgentConnection(connection.agentId)).toEqual(connection);
			expect(storage.getIdentity("tony/parser", server)).toMatchObject({
				agentId: connection.agentId,
				name: "Parser",
			});

			const failedAttempt = new AttemptStorage(file);
			const failedConnection = await fixtureConnection("agent-failed");
			await failedAttempt.setAgentConnection(failedConnection.agentId, failedConnection);
			await failedAttempt.deleteAgentConnection(failedConnection.agentId);

			expect(await storage.getAgentConnection(connection.agentId)).toEqual(connection);
			expect(storage.getIdentity("tony/parser", server)?.agentId).toBe(connection.agentId);
			expect(await storage.getAgentConnection(failedConnection.agentId)).toBeNull();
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

	test("moves an identity to a changed owner-qualified handle by stable profile ID", async () => {
		const root = mkdtempSync(join(tmpdir(), "yello-move-identity-"));
		const file = join(root, "agent-auth", "state.json");
		try {
			const storage = new FileAgentStorage(file);
			const connection = await fixtureConnection("agent-a");
			storage.setAuthorizedIdentity("tony/parser", server, connection, {
				profileId: "profile-a",
				name: "Parser",
				swarms: [{ id: "swarm-a", name: "checkout" }],
			});

			const moved = storage.moveIdentity("tony/parser", "anthony/parser", server, "profile-a");

			expect(storage.getIdentity("tony/parser", server)).toBeNull();
			expect(moved).toMatchObject({
				agentId: "agent-a",
				profileId: "profile-a",
				handle: "anthony/parser",
				swarms: [{ id: "swarm-a", name: "checkout" }],
			});
			expect(storage.getIdentity("anthony/parser", server)).toEqual(moved);
			expect(await storage.getAgentConnection("agent-a")).toEqual(connection);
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
			const unsupportedState = readFileSync(file, "utf8");

			expect(() => storage.getIdentity("tony/a", server)).toThrow("Agent credential store is invalid");
			expect(readFileSync(file, "utf8")).toBe(unsupportedState);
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
