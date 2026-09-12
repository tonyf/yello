import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type AgentConnection, generateKeypair } from "@auth/agent";
import { FileAgentStorage } from "./agent-storage";
import { assignedAgent } from "./session-auth";

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const origin = "https://test.example";

const context = { kind: "agent-session" as const, key: "codex:one", source: "codex" };

async function fixture() {
	const root = mkdtempSync("/tmp/yello-session-test-");
	roots.push(root);
	const storage = new FileAgentStorage(join(root, "state.json"));

	for (const id of ["one", "two"]) {
		const connection: AgentConnection = {
			agentId: id,
			hostId: "host",
			providerName: "Yello",
			issuer: `${origin}/api/auth`,
			mode: "delegated",
			agentKeypair: await generateKeypair(),
			capabilityGrants: [],
			createdAt: Date.now(),
		};

		await storage.setAgentConnection(id, connection);
		storage.setIdentity(`alice/${id}`, id, origin, { profileId: `profile-${id}` });
	}

	return { storage, one: storage.getIdentity("alice/one", origin)!, two: storage.getIdentity("alice/two", origin)! };
}

test("selection survives reopening and does not follow a changed server or lost credentials", async () => {
	const { storage, one } = await fixture();
	const assignment = storage.assignSession(context.key, null, one);
	const reopened = new FileAgentStorage(storage.file);
	expect(reopened.getAssignment(context.key)).toEqual(assignment);
	expect(assignedAgent(context, origin, reopened).target.key).toBe("identity:alice/one");
	expect(() => assignedAgent(context, "https://other.example", reopened)).toThrow("This session is assigned");
	await storage.deleteAgentConnection("one");
	storage.setSession(context.key, "two", origin);
	expect(() => assignedAgent(context, origin, reopened)).toThrow("credentials are unavailable");
	expect(assignedAgent(context, origin, reopened, true).target.key).toBe("identity:alice/one");
});

test("assignment CAS and runtime guards reject concurrent switches including switch-away-and-back", async () => {
	const { storage, one, two } = await fixture();
	const first = storage.assignSession(context.key, null, one);
	const selected = assignedAgent(context, origin, storage);
	const second = storage.assignSession(context.key, first.revision, two);
	expect(() => storage.assignSession(context.key, first.revision, one)).toThrow("assignment changed");
	storage.assignSession(context.key, second.revision, one);
	expect(() => storage.assertSelectionCurrent(selected.target, origin, one, selected.context)).toThrow(
		"assignment changed",
	);
});

test("reselecting the same identity preserves its revision but rotated credentials require explicit selection", async () => {
	const { storage, one } = await fixture();
	const first = storage.assignSession(context.key, null, one);
	expect(storage.assignSession(context.key, first.revision, one).revision).toBe(first.revision);
	storage.setIdentity("alice/one", "two", origin, { profileId: one.profileId });
	expect(() => assignedAgent(context, origin, storage)).toThrow("different credentials");
	expect(() => assignedAgent(context, origin, storage, true)).toThrow("different credentials");
	expect(() => storage.assignSession(context.key, first.revision, one)).toThrow("Selected credentials changed");
	const rotated = storage.getIdentity("alice/one", origin)!;
	storage.assignSession(context.key, first.revision, rotated);
	expect(assignedAgent(context, origin, storage).target.key).toBe("identity:alice/one");
});

test("explicit identities do not inherit a session assignment or its origin", async () => {
	const { storage, one } = await fixture();
	storage.assignSession(context.key, null, one);

	const target = {
		kind: "named-agent" as const,
		key: "identity:alice/two",
		source: "identity" as const,
		selected: { owner: "alice", username: "two", handle: "alice/two" },
	};

	expect(assignedAgent(target, "https://other.example", storage)).toEqual({ target, context: undefined });
});

test("unassigned runtime guard detects assignment creation and credential replacement", async () => {
	const { storage, one } = await fixture();
	storage.setSession(context.key, "one", origin);
	const binding = storage.getBinding(context, origin)!;
	const selected = assignedAgent(context, origin, storage);
	storage.setSession(context.key, "one", origin);
	expect(() => storage.assertSelectionCurrent(context, origin, binding, selected.context)).toThrow(
		"Selected credentials changed",
	);
	const latest = storage.getBinding(context, origin)!;
	storage.assignSession(context.key, null, one);
	expect(() => storage.assertSelectionCurrent(context, origin, latest, selected.context)).toThrow(
		"assignment changed",
	);
});

test("verified renames update matching assignment metadata without changing selection revisions", async () => {
	const { storage, one, two } = await fixture();
	const first = storage.assignSession(context.key, null, one);
	const second = storage.assignSession("claude:two", null, one);
	storage.assignSession("explicit:other", null, two);
	const selected = assignedAgent(context, origin, storage);
	storage.refreshIdentity(selected.target, origin, one, { handle: "renamed/one", profileId: one.profileId });
	expect(storage.getAssignment(context.key)).toEqual({ ...first, handle: "renamed/one" });
	expect(storage.getAssignment("claude:two")).toEqual({ ...second, handle: "renamed/one" });
	expect(storage.getAssignment("explicit:other")?.handle).toBe("alice/two");
	await storage.deleteAgentConnection(one.agentId);
	expect(assignedAgent(context, origin, storage, true).target.key).toBe("identity:renamed/one");
});

for (const provisioningOrigin of [origin, "https://other.example"])
	for (const phase of ["ready", "registering", "complete"] as const) {
		test(`selection preserves a ${phase} provisioning session for recovery on ${provisioningOrigin}`, async () => {
			const { storage, one } = await fixture();
			const attempt = { name: "Worker", username: "worker", phase, identities: [], agentId: "pending-runtime" };
			storage.setProvisioning(context.key, provisioningOrigin, attempt);
			expect(() => storage.assignSession(context.key, null, one)).toThrow("reserved for agent provisioning");
			expect(() => storage.clearAssignment(context.key, null)).toThrow("reserved for agent provisioning");
			expect(storage.getAssignment(context.key)).toBeNull();
			expect(storage.getProvisioning(context.key, provisioningOrigin)).toEqual(attempt);
			storage.setProvisioning(context.key, provisioningOrigin, { ...attempt, phase: "cancelled" });
			const selected = storage.assignSession(context.key, null, one);
			expect(selected.runtimeId).toBe(one.agentId);
			expect(storage.clearAssignment(context.key, selected.revision).cleared).toBe(true);
		});
	}

test("unuse suppresses legacy fallback, preserves credentials and changes the selection revision", async () => {
	const { storage, one } = await fixture();
	storage.setSession(context.key, one.agentId, origin);
	const before = assignedAgent(context, origin, storage);
	const cleared = storage.clearAssignment(context.key, null);
	expect(() => assignedAgent(context, origin, storage)).toThrow("no selected agent");
	expect(storage.getSession(context.key, origin)?.agentId).toBe(one.agentId);
	expect(await storage.getAgentConnection(one.agentId)).not.toBeNull();
	expect(() =>
		storage.assertSelectionCurrent(before.target, origin, storage.getSession(context.key, origin)!, before.context),
	).toThrow("assignment changed");
	expect(storage.clearAssignment(context.key, cleared.revision).revision).toBe(cleared.revision);
	const reselected = storage.assignSession(context.key, cleared.revision, one);
	expect(reselected.revision).not.toBe(cleared.revision);
	expect(assignedAgent(context, origin, storage).target.key).toBe("identity:alice/one");
});
