import { expect, test } from "bun:test";
import { TRANSITION_STALE_MS } from "./delivery/constants";
import { deadline, selected, transition } from "./delivery/fixtures/journal";
import { authorize, lifecycleFixture } from "./delivery/fixtures/lifecycle";
import { parseAgentHandle } from "./identity";
import { requireAgentRuntime } from "./runtime";
import { assignedAgent, assignedAuthTarget, serverMismatch, setAssignmentReadOnly } from "./session-auth";

test("assignment-resolved runtime fails server_mismatch before credential lookup or network", async () => {
	const f = lifecycleFixture();
	const r = selected(f.journal);
	process.env.YELLO_SERVER_URL = "https://other.test";
	await expect(requireAgentRuntime()).rejects.toMatchObject({
		code: "server_mismatch",
		message: expect.stringContaining(r.server_url),
	});
	const assignment = f.journal.assignment(r.context_key, deadline());
	if (!assignment) throw new Error("Expected assignment");
	expect(serverMismatch(assignment, r.server_url)).toBeNull();
	expect(serverMismatch(assignment, "https://other.test")).toContain("yello agent use");
	expect(serverMismatch(assignment, "https://other.test")).toContain(`YELLO_SERVER_URL to ${r.server_url}`);
});

test("explicit named identity is exempt from an unrelated assignment's server mismatch", () => {
	const f = lifecycleFixture();
	selected(f.journal);
	const target = {
		kind: "named-agent" as const,
		key: "identity:owner/other",
		source: "identity" as const,
		selected: parseAgentHandle("owner/other"),
	};
	expect(assignedAuthTarget(target, "https://other.test", f.storage)).toEqual(target);
});

test("login/logout target assignment before completed provisioning, and explicit handle before assignment", async () => {
	const f = lifecycleFixture();
	const r = selected(f.journal, f.context, {
		identityId: "selected-id",
		runtimeId: "selected-runtime",
		handle: "owner/selected",
	});
	await authorize(f.storage, "owner/selected", r.identity_id, r.runtime_id);
	f.storage.setSession(f.context, "old-provisioned", f.serverUrl);
	f.storage.setProvisioning(f.context, f.serverUrl, {
		name: "old",
		username: "old",
		phase: "complete",
		identities: [],
		agentId: "old-provisioned",
	});
	const target = assignedAuthTarget(
		{ kind: "agent-session", key: f.context, source: "codex" },
		f.serverUrl,
		f.storage,
	);
	expect(target).toEqual({
		kind: "named-agent",
		key: "identity:owner/selected",
		source: "identity",
		selected: parseAgentHandle("owner/selected"),
	});
	expect(f.storage.getProvisioning(f.context, f.serverUrl)?.agentId).toBe("old-provisioned");
});

test("assignment runtime mismatch cannot silently adopt rotated credentials", async () => {
	const f = lifecycleFixture();
	selected(f.journal, f.context, { identityId: "id", runtimeId: "old-runtime" });
	await authorize(f.storage, "owner/agent", "id", "new-runtime");
	expect(() =>
		assignedAuthTarget({ kind: "agent-session", key: f.context, source: "codex" }, f.serverUrl, f.storage),
	).toThrow(expect.objectContaining({ code: "identity_mismatch" }));
});

test("read-only assignment resolution warns and never finalizes stale transitions", async () => {
	const f = lifecycleFixture();
	const r = selected(f.journal, f.context, { identityId: "id", runtimeId: "runtime" });
	await authorize(f.storage, "owner/agent", "id", "runtime");
	const t = {
		...transition(f.journal, r, "runtime", { runtimeId: "replacement" }),
		startedAt: Date.now() - TRANSITION_STALE_MS - 1,
	};
	f.journal.enter(r.context_key, t, deadline());
	setAssignmentReadOnly(true);
	const result = assignedAgent(
		{ kind: "agent-session", key: f.context, source: "codex" },
		"https://other.test",
		f.storage,
	);
	expect(result.assignment?.state).toBe("transitioning");
	expect(f.journal.assignment(f.context, deadline())?.state).toBe("transitioning");
});

test("missing credentials permit auth target resolution but remain an error for ordinary commands", () => {
	const f = lifecycleFixture();
	const r = selected(f.journal);
	const target = { kind: "agent-session" as const, key: r.context_key, source: "codex" as const };
	expect(assignedAuthTarget(target, f.serverUrl, f.storage)).toMatchObject({
		kind: "named-agent",
		selected: parseAgentHandle(r.handle),
	});
	expect(() => assignedAgent(target, f.serverUrl, f.storage)).toThrow(
		expect.objectContaining({ code: "missing_credentials" }),
	);
});
