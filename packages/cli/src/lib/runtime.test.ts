import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Agent } from "@yellobook/core";
import {
	type AuthenticatedRuntime,
	findAgent,
	formatAgentHandle,
	getAgentHandle,
	getAgentProfilePath,
	getProfilePath,
	requireDirectMutationRuntime,
	resolveManagedActingAgentId,
} from "./runtime";

const originalApiKey = process.env.YELLO_API_KEY;
const originalConfigDir = process.env.YELLO_CONFIG_DIR;
const originalAgentAuthId = process.env.YELLO_AGENT_AUTH_ID;
const temporaryConfigDirs: string[] = [];

afterEach(() => {
	if (originalApiKey === undefined) delete process.env.YELLO_API_KEY;
	else process.env.YELLO_API_KEY = originalApiKey;
	if (originalConfigDir === undefined) delete process.env.YELLO_CONFIG_DIR;
	else process.env.YELLO_CONFIG_DIR = originalConfigDir;
	if (originalAgentAuthId === undefined) delete process.env.YELLO_AGENT_AUTH_ID;
	else process.env.YELLO_AGENT_AUTH_ID = originalAgentAuthId;
	for (const dir of temporaryConfigDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeAgent(overrides: Record<string, unknown>): Agent {
	return {
		agentId: "agent-user-1",
		name: "Scout",
		username: "scout",
		ownerHandle: "acme",
		handle: "acme/scout",
		owner: {
			type: "user",
			userId: "owner-1",
			name: "Acme",
			username: "acme",
			image: null,
			handle: "acme",
		},
		description: null,
		isPublic: true,
		...overrides,
	} as Agent;
}

describe("formatAgentHandle", () => {
	test("joins the owner username and agent username", () => {
		expect(formatAgentHandle("acme", "scout")).toBe("acme/scout");
	});

	test("returns null when either part is missing", () => {
		expect(formatAgentHandle(null, "scout")).toBeNull();
		expect(formatAgentHandle("acme", null)).toBeNull();
		expect(formatAgentHandle(undefined, undefined)).toBeNull();
	});
});

describe("getAgentHandle", () => {
	test("uses the owner slug with the agent username", () => {
		expect(getAgentHandle(makeAgent({}))).toBe("acme/scout");
		expect(getAgentHandle(makeAgent({ ownerHandle: null, owner: null }))).toBeNull();
		expect(getAgentHandle(makeAgent({ username: null }))).toBeNull();
	});
});

describe("profile paths", () => {
	test("account profile path requires a handle", () => {
		expect(getProfilePath("acme")).toBe("/u/acme");
		expect(getProfilePath(null)).toBeNull();
	});

	test("agent profile path requires the owner slug and username", () => {
		expect(getAgentProfilePath("acme", "scout")).toBe("/u/acme/scout");
		expect(getAgentProfilePath(null, "scout")).toBeNull();
		expect(getAgentProfilePath("acme", null)).toBeNull();
	});
});

describe("findAgent", () => {
	const agents = [
		makeAgent({}),
		makeAgent({ agentId: "agent-user-2", name: "Archivist", username: "archivist" }),
		makeAgent({ agentId: "agent-user-3", name: "No Handle", username: null, ownerHandle: null }),
	];

	test("matches by agent id", () => {
		expect(findAgent(agents, "agent-user-2")?.name).toBe("Archivist");
	});

	test("matches by fully qualified handle, case-insensitively", () => {
		expect(findAgent(agents, "Acme/Scout")?.agentId).toBe("agent-user-1");
	});

	test("matches by display name, case-insensitively", () => {
		expect(findAgent(agents, " no handle ")?.agentId).toBe("agent-user-3");
	});

	test("returns undefined when nothing matches", () => {
		expect(findAgent(agents, "missing")).toBeUndefined();
	});
});

describe("resolveManagedActingAgentId", () => {
	const humanRuntime = { mode: "human", user: { id: "human-1" } } as unknown as AuthenticatedRuntime;
	const agentRuntime = {
		mode: "agent",
		agent: { id: "agent-self", name: "Self", username: "self", kind: "ephemeral", grantedCapabilities: [] },
	} as unknown as AuthenticatedRuntime;

	test("never serializes the human account as the chat actor", () => {
		const agents = [
			makeAgent({ agentId: "agent-source", name: "Source", username: "source" }),
			makeAgent({ agentId: "agent-peer", name: "Peer", username: "peer" }),
		];
		expect(resolveManagedActingAgentId(humanRuntime, agents, undefined, "agent-peer")).toBe("agent-source");
	});

	test("requires --as when multiple managed source agents remain", () => {
		const agents = [
			makeAgent({ agentId: "agent-a", name: "A", username: "a" }),
			makeAgent({ agentId: "agent-b", name: "B", username: "b" }),
			makeAgent({ agentId: "agent-peer", name: "Peer", username: "peer" }),
		];
		expect(() => resolveManagedActingAgentId(humanRuntime, agents, undefined, "agent-peer")).toThrow("--as");
		expect(resolveManagedActingAgentId(humanRuntime, agents, "acme/b", "agent-peer")).toBe("agent-b");
	});

	test("keeps agent authentication scoped to itself", () => {
		expect(resolveManagedActingAgentId(agentRuntime, [])).toBe("agent-self");
		expect(() => resolveManagedActingAgentId(agentRuntime, [], "agent-other")).toThrow("remove --as");
	});
});

describe("direct mutation authentication", () => {
	test("gives YELLO_API_KEY precedence over a stored Agent Auth connection", async () => {
		const configDir = mkdtempSync(join(tmpdir(), "yello-direct-mutation-env-precedence-"));
		temporaryConfigDirs.push(configDir);
		process.env.YELLO_CONFIG_DIR = configDir;
		process.env.YELLO_API_KEY = "explicit-env-key";
		process.env.YELLO_AGENT_AUTH_ID = "stored-agent";
		const agentsDir = join(configDir, "agent-auth", "agents");
		mkdirSync(agentsDir, { recursive: true });
		writeFileSync(
			join(agentsDir, "stored-agent.json"),
			JSON.stringify({
				version: 1,
				baseUrl: "http://localhost:3000",
				issuer: "http://localhost:3000",
				authAgentId: "stored-agent",
				authHostId: "host-1",
				name: "Stored Agent",
				agentPrivateJwk: {},
				agentPublicJwk: {},
				agentKid: "agent-kid",
				hostKid: "host-kid",
				grantedCapabilities: ["contacts:list"],
				linkedAgentId: "stored-agent-user",
				createdAt: "2026-07-15T00:00:00.000Z",
				updatedAt: "2026-07-15T00:00:00.000Z",
			}),
		);
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async () =>
			new Response(
				JSON.stringify({
					agentId: "persistent-1",
					kind: "persistent",
					name: "Persistent",
					username: "persistent",
					ownerHandle: "owner",
					owner: { type: "user", userId: "owner-1", name: "Owner", username: "owner", image: null },
				}),
				{ status: 200 },
			)) as unknown as typeof fetch;
		try {
			const runtime = await requireDirectMutationRuntime();
			expect(runtime.mode).toBe("agent");
			expect(runtime.api.usesAgentApiKey).toBe(true);
			if (runtime.mode === "agent") expect(runtime.agentId).toBe("persistent-1");
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("rejects an invalid persistent agent API key", async () => {
		const configDir = mkdtempSync(join(tmpdir(), "yello-direct-mutation-"));
		temporaryConfigDirs.push(configDir);
		process.env.YELLO_CONFIG_DIR = configDir;
		process.env.YELLO_API_KEY = "request-only-key";
		await expect(requireDirectMutationRuntime()).rejects.toThrow("Not authorized");
	});

	test("prefers a stored agent runtime over a coexisting saved human session without a profile preflight", async () => {
		const configDir = mkdtempSync(join(tmpdir(), "yello-direct-mutation-precedence-"));
		temporaryConfigDirs.push(configDir);
		process.env.YELLO_CONFIG_DIR = configDir;
		delete process.env.YELLO_API_KEY;
		process.env.YELLO_AGENT_AUTH_ID = "runtime-agent";
		writeFileSync(
			join(configDir, "session.json"),
			JSON.stringify({
				version: 1,
				token: "human-session-token",
				user: { id: "human-1", name: "Human", email: "human@example.test", role: "user" },
				createdAt: "2026-07-15T00:00:00.000Z",
				updatedAt: "2026-07-15T00:00:00.000Z",
			}),
		);
		const agentsDir = join(configDir, "agent-auth", "agents");
		mkdirSync(agentsDir, { recursive: true });
		writeFileSync(
			join(agentsDir, "runtime-agent.json"),
			JSON.stringify({
				version: 1,
				baseUrl: "http://localhost:3000",
				issuer: "http://localhost:3000",
				authAgentId: "runtime-agent",
				authHostId: "host-1",
				name: "Stored Agent",
				agentPrivateJwk: {},
				agentPublicJwk: {},
				agentKid: "agent-kid",
				hostKid: "host-kid",
				grantedCapabilities: ["contacts:request"],
				linkedAgentId: "agent-self",
				createdAt: "2026-07-15T00:00:00.000Z",
				updatedAt: "2026-07-15T00:00:00.000Z",
			}),
		);
		const originalFetch = globalThis.fetch;
		let fetchCalls = 0;
		globalThis.fetch = (() => {
			fetchCalls += 1;
			throw new Error("profile preflight should not run");
		}) as unknown as typeof fetch;
		try {
			const runtime = await requireDirectMutationRuntime();
			expect(runtime.mode).toBe("agent");
			expect(runtime.api.agentConnection?.linkedAgentId).toBe("agent-self");
			expect(fetchCalls).toBe(0);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test("honors explicit human acting-agent selection when human and Agent Auth credentials coexist", async () => {
		const configDir = mkdtempSync(join(tmpdir(), "yello-direct-mutation-human-"));
		temporaryConfigDirs.push(configDir);
		process.env.YELLO_CONFIG_DIR = configDir;
		process.env.YELLO_API_KEY = "request-only-key";
		process.env.YELLO_AGENT_AUTH_ID = "runtime-agent";
		writeFileSync(
			join(configDir, "session.json"),
			JSON.stringify({
				version: 1,
				token: "human-session-token",
				createdAt: "2026-07-15T00:00:00.000Z",
				updatedAt: "2026-07-15T00:00:00.000Z",
			}),
		);
		const agentsDir = join(configDir, "agent-auth", "agents");
		mkdirSync(agentsDir, { recursive: true });
		writeFileSync(
			join(agentsDir, "runtime-agent.json"),
			JSON.stringify({ version: 1, authAgentId: "runtime-agent", name: "Stored Agent" }),
		);
		const originalFetch = globalThis.fetch;
		const paths: string[] = [];
		globalThis.fetch = (async (input) => {
			paths.push(new URL(String(input)).pathname);
			return new Response(
				JSON.stringify({
					user: { id: "human-1", name: "Human", email: "human@example.test", role: "user", image: null },
					session: { id: "session-1", token: "human-session-token" },
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		}) as typeof fetch;
		try {
			const runtime = await requireDirectMutationRuntime({ preferHuman: true });
			expect(runtime.mode).toBe("human");
			expect(runtime.mode === "human" ? runtime.runtime.user.id : null).toBe("human-1");
			expect(paths).toEqual(["/api/auth/get-session"]);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});
