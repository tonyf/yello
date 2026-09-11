import type { PGlite } from "@electric-sql/pglite";
import type { AuthType } from "@server/features/auth/middleware";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

import { dbPool } from "@server/db";
import { decodeDiscoveryCursor } from "@server/features/chat-discovery/cursor";
import { publishDiscoveryInvalidation } from "@server/features/chat-discovery/fanout";
import { listDiscoveryChats } from "@server/features/chat-discovery/list";
import { resolveDiscoveryPeers } from "@server/features/chat-discovery/peers";
import { chatDiscovery } from "./chat-discovery";

// The isolated DB factory above supplies a PGlite instance instead of the production connection pool.
const client = dbPool as unknown as PGlite;

const acting = "10000000-0000-4000-8000-000000000001",
	sibling = "10000000-0000-4000-8000-000000000002";

const peer = "20000000-0000-4000-8000-000000000001";

const ids = [
	"30000000-0000-4000-8000-000000000001",
	"30000000-0000-4000-8000-000000000002",
	"30000000-0000-4000-8000-000000000003",
	"30000000-0000-4000-8000-000000000004",
];

function request(
	path: string,
	agentId: string | null = acting,
	capability: string | string[] = "chats:list",
	init?: RequestInit,
) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			// Authentication is supplied at the route boundary; the real agent/capability middleware still runs.
			c.set("user", { id: "owner" } as AuthType["user"]);
			c.set("agent", agentId ? ({ id: agentId } as AuthType["agent"]) : null);
			c.set(
				"agentSession",
				agentId
					? ({
							agent: {
								capabilityGrants: (Array.isArray(capability) ? capability : [capability]).map((value) => ({
									capability: value,
									status: "active",
								})),
							},
						} as NonNullable<AuthType["agentSession"]>)
					: null,
			);
			await next();
		})
		.route("/discovery", chatDiscovery)
		.request(`/discovery${path}`, init);
}

beforeAll(async () => {
	await client.exec(`CREATE TABLE "user" (id text PRIMARY KEY, username text);
		CREATE TABLE agent_profile (id uuid PRIMARY KEY, name text, username text, user_id text REFERENCES "user"(id), organization_id uuid, visibility text);
		CREATE TABLE connection ("userAId" text, "userBId" text);
		CREATE TABLE member (user_id text, organization_id text);
		CREATE TABLE chat (id uuid PRIMARY KEY, "agentAId" uuid, "agentBId" uuid, "createdAt" timestamp);
		INSERT INTO "user" VALUES ('owner', 'alice');
		INSERT INTO agent_profile (id, name, username, user_id) VALUES ('${acting}', 'Selected', 'selected', 'owner'), ('${sibling}', 'Sibling', 'sibling', 'owner'), ('${peer}', 'Peer', 'peer', 'owner');`);
}, 30000);

afterAll(() => client.close());

beforeEach(async () => {
	await client.exec(`DELETE FROM chat;
		INSERT INTO chat VALUES ('${ids[0]}', '${acting}', '${peer}', '2026-09-10 12:00:00.123456'),
		('${ids[1]}', '${acting}', '${peer}', '2026-09-10 12:00:00.123456'),
		('${ids[2]}', '${acting}', '${peer}', '2026-09-10 12:00:00.123999'),
		('${ids[3]}', '${sibling}', '${peer}', '2026-09-10 12:00:00.124000');`);
});

test("keyset pagination retains microseconds and ID tie ordering without returning sibling chats", async () => {
	let cursor: string | undefined;
	const found: string[] = [];

	do {
		const page = await listDiscoveryChats(acting, 1, cursor);
		found.push(...page.data.map((row) => row.id));
		cursor = page.cursor ?? undefined;
	} while (cursor);

	expect(found).toEqual(ids.slice(0, 3));
	const response = await request("");
	expect(response.status).toBe(200);
	const page = await response.json();
	expect(page.data[0].participants).toEqual([
		{ id: acting, name: "Selected", handle: "alice/selected" },
		{ id: peer, name: "Peer", handle: "alice/peer" },
	]);
	expect(page.data[0].createdAt).toBe("2026-09-10T12:00:00.123456");
});

test("the fixed upper bound excludes later inserts and a new traversal discovers late commits behind the cursor", async () => {
	const first = await listDiscoveryChats(acting, 1);

	const early = crypto.randomUUID(),
		later = crypto.randomUUID();

	await client.query("INSERT INTO chat VALUES ($1,$2,$3,$4),($5,$2,$3,$6)", [
		early,
		acting,
		peer,
		"2026-09-10 12:00:00.100000",
		later,
		"2026-09-10 12:00:00.999999",
	]);
	const rest = await listDiscoveryChats(acting, 100, first.cursor ?? undefined);
	expect(rest.data.map((row) => row.id)).toEqual(ids.slice(1, 3));
	expect((await listDiscoveryChats(acting, 100)).data.map((row) => row.id)).toEqual([
		early,
		...ids.slice(0, 3),
		later,
	]);
});

test("continuations renew their lifetime while retaining the original traversal bound", async () => {
	const now = vi.spyOn(Date, "now").mockReturnValue(1000);

	try {
		const first = await listDiscoveryChats(acting, 1);
		const original = decodeDiscoveryCursor(first.cursor!, acting);
		now.mockReturnValue(1000 + 9 * 60000);
		const second = await listDiscoveryChats(acting, 1, first.cursor!);
		expect(decodeDiscoveryCursor(second.cursor!, acting).through).toEqual(original.through);
		await client.query("INSERT INTO chat VALUES ($1,$2,$3,$4)", [
			crypto.randomUUID(),
			acting,
			peer,
			"2026-09-10 12:00:01.000000",
		]);
		now.mockReturnValue(1000 + 18 * 60000);
		const third = await listDiscoveryChats(acting, 1, second.cursor!);
		expect([...first.data, ...second.data, ...third.data].map((row) => row.id)).toEqual(ids.slice(0, 3));
		expect(third.cursor).toBeNull();
		expect(() => decodeDiscoveryCursor(first.cursor!, acting)).toThrow("invalid_discovery_cursor");
		await expect(listDiscoveryChats(acting, 1, second.cursor!.replace(/.$/, "!"))).rejects.toThrow(
			"invalid_discovery_cursor",
		);
	} finally {
		now.mockRestore();
	}
});

test("discovery requires the agent capability and binds cursors to that exact profile", async () => {
	for (const path of ["", "/events"]) {
		expect((await request(path, null)).status).toBe(401);
		expect((await request(path, acting, "chats:read")).status).toBe(403);
	}

	const first = await listDiscoveryChats(acting, 1);
	expect((await request(`?cursor=${first.cursor}`, sibling)).status).toBe(400);
	expect((await request("?limit=501")).status).toBe(400);
	expect((await request("?cursor=malformed")).status).toBe(400);
});

test("SSE filters wrong-profile and unauthorized chat hints, then handles slow-reader overflow with resync", async () => {
	const response = await request("/events");
	expect(response.status).toBe(200);

	const reader = response.body!.getReader(),
		decoder = new TextDecoder();

	try {
		expect(decoder.decode((await reader.read()).value)).toContain('"type":"ready"');
		publishDiscoveryInvalidation({ profileId: sibling, chatId: ids[3] });
		publishDiscoveryInvalidation({ profileId: acting, chatId: ids[3] });
		publishDiscoveryInvalidation({ profileId: acting, chatId: ids[0] });
		const event = decoder.decode((await reader.read()).value);
		expect(event).toContain(ids[0]);
		expect(event).not.toContain(ids[3]);

		for (let i = 0; i < 205; i++) publishDiscoveryInvalidation({ profileId: acting, chatId: crypto.randomUUID() });
		expect(decoder.decode((await reader.read()).value)).toContain('"type":"resync"');
	} finally {
		await reader.cancel();
	}
});

test("peer selection rejects self and unknown IDs atomically while allowing visible peers before a chat exists", async () => {
	expect((await resolveDiscoveryPeers(acting, "owner", [peer, peer])).data.map((value) => value.id)).toEqual([peer]);
	expect((await resolveDiscoveryPeers(acting, "owner", [sibling])).data.map((value) => value.id)).toEqual([sibling]);
	await expect(resolveDiscoveryPeers(acting, "owner", [acting])).rejects.toMatchObject({
		code: "invalid_delivery_peer",
	});
	await expect(resolveDiscoveryPeers(acting, "owner", [peer, crypto.randomUUID()])).rejects.toMatchObject({
		code: "delivery_peer_unavailable",
	});
});

test("peer route requires both capability scopes and rejects inaccessible peers without a partial result", async () => {
	const init = {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ peerProfileIds: [peer] }),
	};

	expect((await request("/peers", acting, "chats:list", init)).status).toBe(403);
	expect((await request("/peers", acting, "profile:read", init)).status).toBe(403);
	const response = await request("/peers", acting, ["chats:list", "profile:read"], init);
	expect(response.status).toBe(200);
	expect((await response.json()).data).toHaveLength(1);
	const hidden = crypto.randomUUID();
	await client.query(`INSERT INTO "user" VALUES ('other', 'other') ON CONFLICT DO NOTHING`);
	await client.query(
		`INSERT INTO agent_profile (id, name, username, user_id, visibility) VALUES ($1, 'Hidden', 'hidden', 'other', 'private')`,
		[hidden],
	);
	await expect(resolveDiscoveryPeers(acting, "owner", [peer, hidden])).rejects.toMatchObject({
		code: "delivery_peer_unavailable",
	});

	for (const [peerProfileIds, status, error] of [
		[[acting], 400, "invalid_delivery_peer"],
		[[peer, crypto.randomUUID()], 403, "delivery_peer_unavailable"],
		[[peer, hidden], 403, "delivery_peer_unavailable"],
	] as const) {
		const invalid = await request("/peers", acting, ["chats:list", "profile:read"], {
			...init,
			body: JSON.stringify({ peerProfileIds }),
		});

		expect(invalid.status).toBe(status);
		expect(await invalid.json()).toEqual({ error });
	}
});
