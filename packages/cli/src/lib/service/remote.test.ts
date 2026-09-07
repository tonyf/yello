import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EventRouteDestination, EventRouteRegistration } from "@yellobook/server/events";
import { CliError } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";
import { type DeliveryBinding, DeliveryStore } from "@/lib/service/store";
import {
	assertRemoteDestination,
	bindRemoteRoute,
	ensureRemoteRoute,
	prepareRouteEnable,
	publicBinding,
	saveApprovedRoute,
} from "./remote";

const directories: string[] = [];
afterEach(() => {
	for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});
function machine() {
	const path = mkdtempSync(join(tmpdir(), "yello-route-"));
	directories.push(path);
	return new DeliveryStore(path);
}
const config: DeliveryBinding = {
	version: 2,
	source: {
		kind: "chat",
		id: "30000000-0000-4000-8000-000000000001",
		generation: "40000000-0000-4000-8000-000000000001",
	},
	name: "route",
	serverUrl: "https://example.test",
	agentId: "agent",
	authAgentId: "auth",
	handle: "owner/agent",
	agentName: "Agent",
	threadId: "session",
	taskTitle: "Task",
	cwd: "/project",
	socket: "/codex.sock",
	scope: { chatId: "30000000-0000-4000-8000-000000000001" },
	scopeTitle: "Chat",
	enabled: true,
	approvedAt: "now",
};
function runtime(register: (input: EventRouteRegistration) => Promise<EventRouteDestination>) {
	return {
		agent: { id: config.agentId },
		authAgentId: config.authAgentId,
		serverUrl: config.serverUrl,
		api: {
			registerEventRoute: register,
		},
	} as unknown as AgentRuntime;
}
function response(input: EventRouteRegistration): EventRouteDestination {
	const { token: _token, ...destination } = input;
	return {
		...destination,
		startNextSeqNum: input.startNextSeqNum ?? "0",
		agentId: config.agentId,
		active: true,
		createdAt: "now",
		lastSeenAt: "now",
	};
}

test("a failed registration preserves its destination credential for an idempotent retry", async () => {
	const store = machine();
	const attempts: EventRouteRegistration[] = [];
	try {
		const rt = runtime(async (input) => {
			attempts.push(input);
			if (attempts.length === 1) throw new TypeError("Lost response");
			return response(input);
		});
		await expect(saveApprovedRoute(store, config, "3", rt)).rejects.toThrow("Lost response");
		expect(store.get(config.name).config.enabled).toBe(false);
		rt.api.events = async (_scope, after, _source, remote) => {
			expect(attempts).toHaveLength(2);
			expect(store.get(config.name).journal.routeRegistered).toBe(true);
			expect(after).toBe("3");
			expect(remote?.id).toBe(attempts[0]?.id);
			return {
				version: 2,
				source: config.source,
				fromSeqNum: after ?? "3",
				nextSeqNum: after ?? "3",
				events: [],
				hasMore: false,
			};
		};
		await prepareRouteEnable(store, config.name, rt);
		expect(attempts).toHaveLength(2);
		expect(attempts[1]).toEqual(attempts[0]);
		expect(bindRemoteRoute(store, store.get(config.name).config, rt).id).toBe(attempts[0]?.id);
		expect(store.get(config.name).journal.nextSeqNum).toBe("3");
	} finally {
		store.close();
	}
});

test("two machines cannot silently replace the same globally reserved destination", async () => {
	const first = machine();
	const second = machine();
	let reserved: EventRouteRegistration | undefined;
	const register = async (input: EventRouteRegistration) => {
		if (reserved && reserved.id !== input.id) throw new CliError("Reserved", "event_route_conflict", 409);
		reserved = input;
		return response(input);
	};
	try {
		await saveApprovedRoute(first, config, "0", runtime(register));
		await expect(
			saveApprovedRoute(second, { ...config, threadId: "another-session" }, "0", runtime(register)),
		).rejects.toMatchObject({ code: "event_route_conflict" });
		expect(first.hostId()).not.toBe(second.hostId());
		expect(first.get(config.name).config.enabled).toBe(true);
		expect(second.get(config.name).config.enabled).toBe(false);
		expect(second.get(config.name).journal.lastError).toBe("event_route_conflict");
	} finally {
		first.close();
		second.close();
	}
});

test("copied destination credentials cannot select a new machine, harness, session, or directory", async () => {
	const store = machine();
	const other = machine();
	try {
		await saveApprovedRoute(
			store,
			config,
			"0",
			runtime(async (input) => response(input)),
		);
		const saved = store.get(config.name).config;
		expect(() => assertRemoteDestination(saved, other.hostId())).toThrow("different machine");
		for (const changed of [
			{ ...saved, threadId: "fork" },
			{ ...saved, cwd: "/other" },
			{ ...saved, harness: "claude" as const },
		])
			expect(() => assertRemoteDestination(changed, store.hostId())).toThrow("different machine");
		expect(JSON.stringify(publicBinding(saved))).not.toContain(saved.remote?.token ?? "missing");
		store.markDisconnected(config.name);
		expect(() => store.setEnabled(config.name, true)).toThrow("disconnected");
	} finally {
		store.close();
		other.close();
	}
});

test("preserves exact checkpoints and never initializes a route twice", async () => {
	const store = machine();
	try {
		await saveApprovedRoute(
			store,
			config,
			"9007199254740993",
			runtime(async (input) => response(input)),
		);
		const { journal } = store.get(config.name);
		journal.nextSeqNum = "9007199254740995";
		store.saveJournal(config.name, journal);
		await ensureRemoteRoute(
			store,
			config.name,
			runtime(async (input) => response(input)),
		);
		expect(store.get(config.name).journal.nextSeqNum).toBe("9007199254740995");
	} finally {
		store.close();
	}
});

test("rebinding rejects changed profile, auth identity, or server before using a saved credential", async () => {
	const store = machine();
	try {
		const rt = runtime(async (input) => response(input));
		await saveApprovedRoute(store, config, "0", rt);
		const saved = store.get(config.name).config;
		for (const changed of [
			{ ...rt, agent: { ...rt.agent, id: "other" } },
			{ ...rt, authAgentId: "other" },
			{ ...rt, serverUrl: "https://other.test" },
		]) {
			expect(() => bindRemoteRoute(store, saved, changed)).toThrow("Route identity mismatch");
		}
		expect(saved.remote).toEqual(bindRemoteRoute(store, saved, rt));
	} finally {
		store.close();
	}
});
test("quarantines legacy PostgreSQL journals without converting or deleting their cursor", () => {
	const path = mkdtempSync(join(tmpdir(), "yello-legacy-route-"));
	directories.push(path);
	const store = new DeliveryStore(path),
		raw = new Database(join(path, "wakeups.sqlite"));
	const legacyConfig = JSON.stringify({ ...config, version: 1, source: undefined });
	const legacyJournal = JSON.stringify({ cursor: 42, pending: { batchId: "uncertain-batch", phase: "uncertain" } });
	raw.query("INSERT INTO bindings VALUES (?, ?, ?)").run(config.name, legacyConfig, legacyJournal);
	try {
		expect(() => store.get(config.name)).toThrow("PostgreSQL event cursors");
		expect(store.list()).toHaveLength(0);
		expect(store.legacyBindings()).toHaveLength(1);
		expect(raw.query<{ journal: string }, []>("SELECT journal FROM bindings").get()?.journal).toBe(legacyJournal);
	} finally {
		raw.close();
		store.close();
	}
});
