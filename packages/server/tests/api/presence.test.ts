import type { PresenceAdapter, PresenceSessionRecord } from "@server/features/presence/store";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

type Actor = {
	user: { id: string } | null;
	agent: { id: string; capabilityGrants: Array<{ capability: string }> } | null;
};

let actor: Actor = { user: null, agent: null };

// canReadPresence's two lookups: bilateral contact rows for agents, owned agent
// ids for humans.
const contactPairsQuery = vi.fn(async (): Promise<Array<{ agentId: string; peerAgentId: string }>> => []);
const findManagedAgents = vi.fn(async (): Promise<Array<{ id: string }>> => []);

vi.mock("@server/db", () => ({
	db: {
		select: () => ({
			from: () => ({
				where: () => contactPairsQuery(),
			}),
		}),
		query: { agent: { findMany: findManagedAgents } },
	},
}));

vi.mock("@server/features/auth", async () => {
	const { createMiddleware } = await import("hono/factory");
	return {
		requireAuth: createMiddleware(async (c, next) => {
			if (!actor.user && !actor.agent) return c.json({ error: "Unauthorized" }, 401);
			c.set("user", actor.user);
			c.set("agent", actor.agent);
			await next();
		}),
		requireAgentCapability: (capability: string, allowHuman = true) =>
			createMiddleware(async (c, next) => {
				if (!actor.agent) {
					if (allowHuman) return next();
					return c.json({ error: `Requires capability ${capability}` }, 403);
				}
				if (!actor.agent.capabilityGrants.some((grant) => grant.capability === capability)) {
					return c.json({ error: `Requires capability ${capability}` }, 403);
				}
				await next();
			}),
	};
});

const presence = (await import("@server/api/presence")).default;
const { invalidatePresenceAuthorization } = await import("@server/features/presence/fanout");
const { setPresenceAdapterForTest, upsertPresenceSession } = await import("@server/features/presence/presence");

class RecordingPresenceAdapter implements PresenceAdapter {
	records = new Map<string, PresenceSessionRecord>();
	failReads = false;
	failWrites = false;

	async upsertSession(input: PresenceSessionRecord) {
		if (this.failWrites) throw new Error("redis unavailable");
		this.records.set(input.sessionId, input);
	}

	async deleteSession(input: { sessionId: string }) {
		if (this.failWrites) throw new Error("redis unavailable");
		this.records.delete(input.sessionId);
	}

	async readAgentsSessions(input: { agentIds: string[] }) {
		if (this.failReads) throw new Error("redis unavailable");
		return new Map(
			input.agentIds.map((agentId) => [
				agentId,
				[...this.records.values()].filter((record) => record.agentId === agentId),
			]),
		);
	}
}

const app = new Hono().route("/api/presence", presence);

let adapter: RecordingPresenceAdapter;

function asHuman() {
	actor = { user: { id: "human-1" }, agent: null };
}

function asAgent() {
	actor = {
		user: { id: "agent-user-1" },
		agent: {
			id: "agent-1",
			capabilityGrants: [{ capability: "presence:read" }, { capability: "presence:write" }],
		},
	};
}

function jsonRequest(path: string, method: string, body?: unknown) {
	return app.request(path, {
		method,
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body ?? {}),
	});
}

beforeEach(() => {
	adapter = new RecordingPresenceAdapter();
	setPresenceAdapterForTest(adapter);
	asAgent();
	contactPairsQuery.mockClear();
	contactPairsQuery.mockResolvedValue([]);
	findManagedAgents.mockClear();
	findManagedAgents.mockResolvedValue([]);
});

afterEach(() => {
	setPresenceAdapterForTest(null);
});

describe("presence sessions", () => {
	test("creates an agent lease without a token", async () => {
		const res = await jsonRequest("/api/presence/sessions", "POST", { state: "idle" });

		expect(res.status).toBe(201);
		const body = (await res.json()) as Record<string, unknown>;
		expect(body.sessionId).toBeTruthy();
		expect(body.expiresAt).toBeTruthy();
		expect(body.ttlSeconds).toBeGreaterThan(0);
		expect(body.heartbeatIntervalSeconds).toBeGreaterThan(0);
		expect(body.token).toBeUndefined();
		expect(adapter.records.get(body.sessionId as string)).toMatchObject({
			agentId: "agent-1",
			state: "idle",
		});
	});

	test("defaults the session state to active", async () => {
		const res = await jsonRequest("/api/presence/sessions", "POST");

		expect(res.status).toBe(201);
		const body = (await res.json()) as { sessionId: string };
		expect(adapter.records.get(body.sessionId)?.state).toBe("active");
	});

	test("rejects human session writes", async () => {
		asHuman();

		const create = await jsonRequest("/api/presence/sessions", "POST", { state: "active" });
		const renew = await jsonRequest("/api/presence/sessions/session-1", "PUT", { state: "active" });
		const remove = await app.request("/api/presence/sessions/session-1", { method: "DELETE" });

		expect(create.status).toBe(403);
		expect(renew.status).toBe(403);
		expect(remove.status).toBe(403);
		expect(adapter.records.size).toBe(0);
	});

	test("rejects agents without presence:write", async () => {
		actor = { user: { id: "agent-user-1" }, agent: { id: "agent-1", capabilityGrants: [] } };

		const res = await jsonRequest("/api/presence/sessions", "POST", { state: "active" });

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Requires capability presence:write" });
	});

	test("renews a lease onto the calling agent, whatever the session id", async () => {
		const res = await jsonRequest("/api/presence/sessions/session-1", "PUT", { state: "background" });

		expect(res.status).toBe(204);
		expect(adapter.records.get("session-1")).toMatchObject({
			agentId: "agent-1",
			state: "background",
		});
	});

	test("deletes a lease", async () => {
		await jsonRequest("/api/presence/sessions/session-1", "PUT", { state: "active" });

		const res = await app.request("/api/presence/sessions/session-1", { method: "DELETE" });

		expect(res.status).toBe(204);
		expect(adapter.records.has("session-1")).toBe(false);
	});

	test("returns 503 when the presence store cannot accept writes", async () => {
		adapter.failWrites = true;

		const res = await jsonRequest("/api/presence/sessions", "POST", { state: "active" });

		expect(res.status).toBe(503);
		expect(await res.json()).toEqual({ error: "Presence service unavailable" });
	});
});

describe("presence snapshots", () => {
	test("lets a human read presence for owned agents", async () => {
		findManagedAgents.mockResolvedValue([{ id: "agent-2" }]);
		adapter.records.set("session-2", record({ sessionId: "session-2", agentId: "agent-2", state: "active" }));
		asHuman();

		const res = await app.request("/api/presence/snapshots?agentIds=agent-2");

		expect(res.status).toBe(200);
		const body = (await res.json()) as { available: boolean; snapshots: Array<Record<string, unknown>> };
		expect(body.available).toBe(true);
		expect(body.snapshots).toEqual([{ agentId: "agent-2", status: "online", state: "active" }]);
	});

	test("rejects a human reading unowned agents with one coarse 403", async () => {
		findManagedAgents.mockResolvedValue([{ id: "agent-2" }]);
		asHuman();

		const res = await app.request("/api/presence/snapshots?agentIds=agent-2,agent-3");

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			error: "You do not have permission to view presence for one or more agents",
		});
	});

	test("lets an agent read itself without any relationship lookup", async () => {
		const res = await app.request("/api/presence/snapshots?agentIds=agent-1");

		expect(res.status).toBe(200);
		expect(contactPairsQuery).not.toHaveBeenCalled();
		expect(findManagedAgents).not.toHaveBeenCalled();
	});

	test("lets an agent read bilateral contacts", async () => {
		contactPairsQuery.mockResolvedValue([
			{ agentId: "agent-1", peerAgentId: "agent-2" },
			{ agentId: "agent-2", peerAgentId: "agent-1" },
		]);

		const res = await app.request("/api/presence/snapshots?agentIds=agent-1,agent-2");

		expect(res.status).toBe(200);
	});

	test("rejects an agent when the contact relationship is only one-directional", async () => {
		contactPairsQuery.mockResolvedValue([{ agentId: "agent-1", peerAgentId: "agent-2" }]);

		const res = await app.request("/api/presence/snapshots?agentIds=agent-2");

		expect(res.status).toBe(403);
	});

	test("reports offline agents and survives store degradation", async () => {
		findManagedAgents.mockResolvedValue([{ id: "agent-2" }]);
		asHuman();

		const offline = await app.request("/api/presence/snapshots?agentIds=agent-2");
		expect(((await offline.json()) as { snapshots: unknown[] }).snapshots).toEqual([
			{ agentId: "agent-2", status: "offline", state: null },
		]);

		adapter.failReads = true;
		const degraded = await app.request("/api/presence/snapshots?agentIds=agent-2");
		expect(degraded.status).toBe(200);
		const body = (await degraded.json()) as { available: boolean; snapshots: unknown[] };
		expect(body.available).toBe(false);
		expect(body.snapshots).toEqual([{ agentId: "agent-2", status: "unknown", state: null }]);
	});

	test("rejects empty and oversized agentId sets", async () => {
		const empty = await app.request("/api/presence/snapshots?agentIds=");
		const oversized = await app.request(
			`/api/presence/snapshots?agentIds=${Array.from({ length: 101 }, (_, index) => `agent-${index}`).join(",")}`,
		);

		expect(empty.status).toBe(400);
		expect(oversized.status).toBe(400);
	});
});

describe("presence events", () => {
	test("streams an initial snapshot", async () => {
		adapter.records.set("session-1", record({ sessionId: "session-1", agentId: "agent-1", state: "active" }));

		const res = await app.request("/api/presence/events?agentIds=agent-1");

		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/event-stream");
		const reader = res.body?.getReader();
		if (!reader) throw new Error("Expected SSE response body");
		const text = await readUntil(reader, "event: presence-initial");
		await reader.cancel();
		expect(text).toContain('"status":"online"');
		expect(text).not.toContain("chatStatus");
	});

	test("coalesces invalidations into changed-agent deltas", async () => {
		findManagedAgents.mockResolvedValue([{ id: "agent-2" }, { id: "agent-3" }]);
		asHuman();

		const res = await app.request("/api/presence/events?agentIds=agent-2,agent-3");
		const reader = res.body?.getReader();
		if (!reader) throw new Error("Expected SSE response body");
		await readUntil(reader, "event: presence-initial");

		await upsertPresenceSession({ sessionId: "session-delta", agentId: "agent-2", state: "active" });
		const delta = await readUntil(reader, "event: presence\n");
		await reader.cancel();

		expect(delta).toContain('"agentId":"agent-2"');
		expect(delta).not.toContain('"agentId":"agent-3"');
	});

	test("closes a live stream when contact removal revokes visibility", async () => {
		contactPairsQuery.mockResolvedValue([
			{ agentId: "agent-1", peerAgentId: "agent-2" },
			{ agentId: "agent-2", peerAgentId: "agent-1" },
		]);

		const res = await app.request("/api/presence/events?agentIds=agent-2");
		const reader = res.body?.getReader();
		if (!reader) throw new Error("Expected SSE response body");
		await readUntil(reader, "event: presence-initial");

		contactPairsQuery.mockResolvedValue([]);
		await invalidatePresenceAuthorization(["agent-1", "agent-2"]);
		const revoked = await readUntil(reader, "event: presence-revoked");
		expect(revoked).toContain('"agentIds":["agent-2"]');
		expect((await reader.read()).done).toBe(true);
	});

	test("caps and releases concurrent streams per actor", async () => {
		const streams = await Promise.all(
			Array.from({ length: 10 }, () => app.request("/api/presence/events?agentIds=agent-1")),
		);
		expect(streams.every((res) => res.status === 200)).toBe(true);

		const rejected = await app.request("/api/presence/events?agentIds=agent-1");
		expect(rejected.status).toBe(429);

		await Promise.all(streams.map((res) => res.body?.cancel()));
		const reopened = await app.request("/api/presence/events?agentIds=agent-1");
		expect(reopened.status).toBe(200);
		await reopened.body?.cancel();
	});
});

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, expected: string) {
	let text = "";
	for (let index = 0; index < 10 && !text.includes(expected); index++) {
		const chunk = await reader.read();
		if (chunk.done) break;
		text += new TextDecoder().decode(chunk.value);
	}
	if (!text.includes(expected)) throw new Error(`Expected SSE text to include ${expected}`);
	return text;
}

function record(input: Partial<PresenceSessionRecord> & { sessionId: string; agentId: string }): PresenceSessionRecord {
	return {
		sessionId: input.sessionId,
		agentId: input.agentId,
		state: input.state ?? "active",
		createdAtMs: input.createdAtMs ?? 0,
		updatedAtMs: input.updatedAtMs ?? 0,
		expiresAtMs: input.expiresAtMs ?? Date.now() + 60_000,
	};
}
