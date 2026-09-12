import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentConnection, generateKeypair, type ProviderConfig } from "@auth/agent";
import { acquireLoginLease, FileAgentStorage, sessionBindingKey } from "@/lib/agent-storage";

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

describe("agent credential storage", () => {
	test("atomically stores exact per-session bindings with owner-only modes", async () => {
		const root = mkdtempSync(join(tmpdir(), "yello-agent-state-"));
		const file = join(root, "agent-auth-v2", "state.json");

		try {
			const storage = new FileAgentStorage(file);
			const connection = await fixtureConnection("agent-a");
			await storage.setAgentConnection(connection.agentId, connection);
			await storage.setProviderConfig(provider.issuer, provider);
			const approvalExpiresAt = new Date(Date.now() + 60_000).toISOString();
			storage.setSession("codex:one", connection.agentId, "https://example.test", { approvalExpiresAt });

			expect(storage.lastSetAgentId).toBe("agent-a");
			expect(storage.getSession("codex:one", "https://example.test")).toMatchObject({
				agentId: "agent-a",
				approvalExpiresAt,
			});
			expect(storage.getSession("codex:one", "https://other.test")).toBeNull();
			storage.setSession("codex:one", connection.agentId, "https://example.test");
			expect(storage.getSession("codex:one", "https://example.test")?.approvalExpiresAt).toBeUndefined();
			expect(statSync(file).mode & 0o777).toBe(0o600);
			expect(JSON.parse(readFileSync(file, "utf8")).version).toBe(2);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("indexes saved credentials by full agent handle", async () => {
		const root = mkdtempSync(join(tmpdir(), "yello-agent-identities-"));
		const file = join(root, "agent-auth-v2", "state.json");

		try {
			const storage = new FileAgentStorage(file);
			const connection = await fixtureConnection("agent-a");
			await storage.setAgentConnection(connection.agentId, connection);
			storage.setIdentity("alice/helper", connection.agentId, "https://example.test", {
				name: "Helper",
				kind: "ephemeral",
			});

			expect(storage.getIdentity("alice/helper", "https://example.test")).toMatchObject({
				handle: "alice/helper",
				agentId: "agent-a",
				name: "Helper",
			});
			expect(storage.listIdentities("https://example.test")).toHaveLength(1);

			await storage.deleteAgentConnection(connection.agentId);
			expect(storage.getIdentity("alice/helper", "https://example.test")).toBeNull();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("keeps the same harness session independently bound across servers", () => {
		const root = mkdtempSync(join(tmpdir(), "yello-server-sessions-"));
		const file = join(root, "agent-auth-v2", "state.json");

		try {
			const storage = new FileAgentStorage(file);
			storage.setSession("default", "agent-a", "https://a.example");
			storage.setSession("default", "agent-b", "https://b.example");

			expect(storage.getSession("default", "https://a.example")?.agentId).toBe("agent-a");
			expect(storage.getSession("default", "https://b.example")?.agentId).toBe("agent-b");
			const sessions = JSON.parse(readFileSync(file, "utf8")).sessions as Record<string, unknown>;
			expect(Object.keys(sessions).sort()).toEqual(
				[
					sessionBindingKey("default", "https://a.example"),
					sessionBindingKey("default", "https://b.example"),
				].sort(),
			);

			storage.deleteSession("default", "https://a.example");
			expect(storage.getSession("default", "https://a.example")).toBeNull();
			expect(storage.getSession("default", "https://b.example")?.agentId).toBe("agent-b");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("keeps the current session until a replacement registration commits", async () => {
		const root = mkdtempSync(join(tmpdir(), "yello-registration-transaction-"));
		const file = join(root, "agent-auth-v2", "state.json");

		try {
			const storage = new FileAgentStorage(file);
			const current = await fixtureConnection("agent-current");
			const candidate = await fixtureConnection("agent-candidate");
			await storage.setAgentConnection(current.agentId, current);
			await storage.setAgentConnection(candidate.agentId, candidate);
			storage.setSession("default", current.agentId, "https://example.test");

			storage.stageRegistration("default", candidate.agentId, "https://example.test");
			expect(storage.getRegistration("default", "https://example.test")?.agentId).toBe(candidate.agentId);
			expect(storage.getSession("default", "https://example.test")?.agentId).toBe(current.agentId);

			storage.abortRegistration("default", candidate.agentId, "https://example.test");
			expect(storage.getRegistration("default", "https://example.test")).toBeNull();
			expect(storage.getSession("default", "https://example.test")?.agentId).toBe(current.agentId);
			expect(await storage.getAgentConnection(current.agentId)).not.toBeNull();
			expect(await storage.getAgentConnection(candidate.agentId)).toBeNull();

			await storage.setAgentConnection(candidate.agentId, candidate);
			storage.stageRegistration("default", candidate.agentId, "https://example.test");
			storage.commitRegistration(
				"default",
				candidate.agentId,
				"https://example.test",
				storage.getSession("default", "https://example.test"),
			);
			expect(storage.getRegistration("default", "https://example.test")).toBeNull();
			expect(storage.getSession("default", "https://example.test")?.agentId).toBe(candidate.agentId);
			expect(await storage.getAgentConnection(current.agentId)).not.toBeNull();
			expect(await storage.getAgentConnection(candidate.agentId)).not.toBeNull();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("migrates an early v2 harness-only binding without overwriting another server", () => {
		const root = mkdtempSync(join(tmpdir(), "yello-session-migration-"));
		const file = join(root, "agent-auth-v2", "state.json");

		try {
			const storage = new FileAgentStorage(file);
			storage.setSession("default", "agent-a", "https://a.example");
			const state = JSON.parse(readFileSync(file, "utf8"));
			state.sessions = {
				default: state.sessions[sessionBindingKey("default", "https://a.example")],
			};
			writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);

			storage.setSession("default", "agent-b", "https://b.example");
			expect(storage.getSession("default", "https://b.example")?.agentId).toBe("agent-b");
			expect(storage.getSession("default", "https://a.example")?.agentId).toBe("agent-a");
			const migrated = JSON.parse(readFileSync(file, "utf8")).sessions as Record<string, unknown>;
			expect(migrated.default).toBeUndefined();
			expect(migrated[sessionBindingKey("default", "https://a.example")]).toBeDefined();
			expect(migrated[sessionBindingKey("default", "https://b.example")]).toBeDefined();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("serializes registrations for one session without blocking a different session", () => {
		const root = mkdtempSync(join(tmpdir(), "yello-login-lease-"));
		const previous = process.env.YELLO_CONFIG_DIR;
		process.env.YELLO_CONFIG_DIR = root;

		try {
			const release = acquireLoginLease("session-one", "https://example.test");
			expect(() => acquireLoginLease("session-one", "https://example.test")).toThrow("already in progress");
			const releaseOther = acquireLoginLease("session-two", "https://example.test");
			releaseOther();
			release();
			const releaseAgain = acquireLoginLease("session-one", "https://example.test");
			releaseAgain();
		} finally {
			if (previous === undefined) delete process.env.YELLO_CONFIG_DIR;
			else process.env.YELLO_CONFIG_DIR = previous;
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("atomically keeps one shared host identity across storage adapters", async () => {
		const root = mkdtempSync(join(tmpdir(), "yello-host-identity-"));
		const file = join(root, "agent-auth-v2", "state.json");

		try {
			const first = new FileAgentStorage(file);
			const second = new FileAgentStorage(file);
			const [one, two] = await Promise.all([first.ensureHostIdentity(), second.ensureHostIdentity()]);
			expect(one.keypair.publicKey.kid).toBe(two.keypair.publicKey.kid);
			expect((await first.getHostIdentity())?.keypair.publicKey.kid).toBe(one.keypair.publicKey.kid);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("credential replacement conflicts", () => {
	for (const change of ["replace", "logout"] as const)
		test(`registration cannot overwrite a concurrent ${change}`, async () => {
			const root = mkdtempSync(join(tmpdir(), "yello-commit-conflict-"));

			try {
				const storage = new FileAgentStorage(join(root, "state.json"));
				const server = "https://example.test";

				for (const id of ["old", "candidate", "other"])
					await storage.setAgentConnection(id, await fixtureConnection(id));
				storage.setSession("default", "old", server);
				const expected = storage.getSession("default", server);
				storage.stageRegistration("default", "candidate", server);

				if (change === "replace") storage.setSession("default", "other", server);
				else await storage.deleteAgentConnection("old");
				expect(() => storage.commitRegistration("default", "candidate", server, expected)).toThrow(
					"target changed",
				);
				expect(storage.getSession("default", server)?.agentId ?? null).toBe(change === "replace" ? "other" : null);
				expect(storage.getRegistration("default", server)?.agentId).toBe("candidate");
				expect(await storage.getAgentConnection("other")).not.toBeNull();
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		});

	test("a delayed lookup cannot restore a logged-out identity", async () => {
		const root = mkdtempSync(join(tmpdir(), "yello-refresh-conflict-"));

		try {
			const storage = new FileAgentStorage(join(root, "state.json"));
			const server = "https://example.test";
			await storage.setAgentConnection("worker", await fixtureConnection("worker"));
			storage.setSession("default", "worker", server);
			const expected = storage.getSession("default", server);

			if (!expected) throw new Error("Missing fixture binding");
			await storage.deleteAgentConnection("worker");
			expect(() =>
				storage.refreshIdentity({ kind: "agent-session", key: "default", source: "default" }, server, expected, {
					handle: "alice/worker",
				}),
			).toThrow("credentials changed");
			expect(storage.getIdentity("alice/worker", server)).toBeNull();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("refreshing a renamed profile removes its old handle without changing session assignments", async () => {
		const root = mkdtempSync(join(tmpdir(), "yello-handle-refresh-"));

		try {
			const storage = new FileAgentStorage(join(root, "state.json"));
			const server = "https://example.test";
			await storage.setAgentConnection("worker", await fixtureConnection("worker"));
			storage.setIdentity("alice/old-name", "worker", server, { profileId: "profile-worker" });
			storage.setSession("default", "worker", server);
			const expected = storage.getSession("default", server);

			if (!expected) throw new Error("Missing fixture binding");
			storage.refreshIdentity({ kind: "agent-session", key: "default", source: "default" }, server, expected, {
				handle: "alice/new-name",
				profileId: "profile-worker",
			});
			expect(storage.getIdentity("alice/old-name", server)).toBeNull();
			expect(storage.getIdentity("alice/new-name", server)?.profileId).toBe("profile-worker");
			expect(storage.getSession("default", server)).toEqual(expected);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

test("a delayed registration cannot overwrite an identity committed by another harness", async () => {
	const root = mkdtempSync(join(tmpdir(), "yello-shared-identity-conflict-"));

	try {
		const storage = new FileAgentStorage(join(root, "state.json"));
		const server = "https://example.test";
		const identity = { handle: "alice/researcher", kind: "persistent" as const, profileId: "profile-researcher" };

		for (const id of ["older", "newer"]) await storage.setAgentConnection(id, await fixtureConnection(id));
		const expected = storage.getIdentity(identity.handle, server);
		storage.stageRegistration("codex:first", "older", server);
		storage.stageRegistration("codex:second", "newer", server);
		storage.commitRegistration("codex:second", "newer", server, null, { expected, value: identity });
		expect(() =>
			storage.commitRegistration("codex:first", "older", server, null, { expected, value: identity }),
		).toThrow("named identity changed");
		expect(storage.getIdentity(identity.handle, server)?.agentId).toBe("newer");
		expect(storage.getSession("codex:first", server)).toBeNull();
		expect(storage.getRegistration("codex:first", server)?.agentId).toBe("older");
		const newer = storage.getSession("codex:second", server);

		if (!newer) throw new Error("Missing committed runtime");
		storage.refreshIdentity({ kind: "agent-session", key: "codex:second", source: "codex" }, server, newer, identity);
		expect(storage.getIdentity(identity.handle, server)?.agentId).toBe("newer");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

for (const legacy of [false, true]) {
	test(`metadata refresh does not invalidate authorization (legacy: ${legacy})`, async () => {
		const root = mkdtempSync(join(tmpdir(), "yello-revision-"));

		try {
			const storage = new FileAgentStorage(join(root, "state.json"));
			const server = "https://example.test";

			const target = {
				kind: "named-agent" as const,
				selected: { owner: "alice", username: "worker", handle: "alice/worker" },
				key: "identity:alice/worker",
				source: "identity" as const,
			};

			for (const id of ["old", "new"]) await storage.setAgentConnection(id, await fixtureConnection(id));
			storage.setIdentity("alice/worker", "old", server, { profileId: "profile-worker" });

			if (legacy) {
				const state = JSON.parse(readFileSync(storage.file, "utf8"));
				delete state.sessions[sessionBindingKey(target.key, server)].assignmentRevision;
				writeFileSync(storage.file, JSON.stringify(state));
			}

			const expected = storage.getIdentity("alice/worker", server);

			if (!expected) throw new Error("Missing binding");
			storage.stageRegistration(target.key, "new", server);
			await Bun.sleep(2);
			storage.refreshIdentity(target, server, expected, {
				handle: "alice/worker",
				profileId: "profile-worker",
				name: "Updated",
			});
			storage.commitRegistration(target.key, "new", server, expected, {
				expected,
				value: { handle: "alice/worker", profileId: "profile-worker" },
			});
			expect(storage.getIdentity("alice/worker", server)?.agentId).toBe("new");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
}

test("reassigning the same runtime still invalidates an older authorization snapshot", async () => {
	const root = mkdtempSync(join(tmpdir(), "yello-reassign-"));

	try {
		const storage = new FileAgentStorage(join(root, "state.json"));
		const server = "https://example.test";

		for (const id of ["old", "new"]) await storage.setAgentConnection(id, await fixtureConnection(id));
		storage.setSession("default", "old", server);
		const expected = storage.getSession("default", server);
		storage.stageRegistration("default", "new", server);
		storage.setSession("default", "old", server);
		expect(() => storage.commitRegistration("default", "new", server, expected)).toThrow("target changed");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
