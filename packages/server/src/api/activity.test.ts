import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { RangeNotSatisfiableError, S2Error, type ReadRecord } from "@s2-dev/streamstore";
import type { AuthType } from "@server/features/auth/middleware";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({
	records: new Map<string, ReadRecord[]>(),
	tails: new Map<string, number>(),
	read: vi.fn(),
	readSession: vi.fn(),
}));

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

vi.mock("@server/infra/s2", () => ({
	getS2Basin: () => ({
		stream: (name: string) => ({
			readSession: (input: unknown, options: unknown) => storage.readSession(name, input, options),
			checkTail: async () => ({
				tail: { seqNum: storage.tails.get(name) ?? (storage.records.get(name) ?? []).length },
			}),
			read: (
				input: { start: { from: { seqNum?: number; timestamp?: number } }; stop: { limits: { count: number } } },
				options: { signal?: AbortSignal },
			) => storage.read(name, input, options),
		}),
	}),
}));

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import * as viewerCursors from "@server/features/chat/viewer-cursors";
import { newDirectionalLayout, type DirectionalLayout, type DirectionalRecord } from "@server/protocol/directional";
import { ActivityResponse } from "@server/schemas/activity";
import { activity } from "./activity";

const client = dbPool as unknown as PGlite;

const alice = "10000000-0000-4000-8000-000000000001",
	bob = "10000000-0000-4000-8000-000000000002",
	outsider = "10000000-0000-4000-8000-000000000003";

const a = "20000000-0000-4000-8000-000000000001",
	b = "20000000-0000-4000-8000-000000000002",
	c = "20000000-0000-4000-8000-000000000003";

const chatId = "30000000-0000-4000-8000-000000000001",
	hiddenChat = "30000000-0000-4000-8000-000000000002";

const group = "40000000-0000-4000-8000-000000000001";

let layout: DirectionalLayout;

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

function request(query = "", identity: "human" | "agent" | "anonymous" = "human", userId = alice, init?: RequestInit) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (ctx, next) => {
			ctx.set("user", identity === "anonymous" ? null : { id: userId, name: "Owner", email: "owner@example.test" });
			ctx.set("agent", identity === "agent" ? ({ id: a } as NonNullable<AuthType["agent"]>) : null);
			ctx.set("agentSession", null);
			await next();
		})
		.route("/activity", activity)
		.request(`/activity${query.startsWith("/") ? query : query ? `?${query}` : ""}`, init);
}

async function snapshot(query = "", userId = alice) {
	const response = await request(query, "human", userId);
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toBe("no-store");

	return ActivityResponse.parse(await response.json());
}

function append(direction = layout.directions[0], content = "A message", at = minutesAgo(1), control = false) {
	const records = storage.records.get(direction.streamId) ?? [];

	const record: DirectionalRecord = {
		v: 2,
		type: "chat.message",
		chatId: chatId,
		authorAgentId: direction.agentId,
		operationId: crypto.randomUUID(),
		recordIndex: 0,
		message: {
			chatId: chatId,
			fromAgentId: direction.agentId,
			toAgentId: direction.agentId === a ? b : a,
			clientMessageId: crypto.randomUUID(),
			content,
			contentSha256: "hash",
			signature: { kid: "key", alg: "ES256", value: "sig", createdAt: new Date(0).toISOString() },
		},
	};

	records.push({
		seqNum: records.length,
		timestamp: at,
		headers: control ? [["", "fence"]] : [],
		body: control ? "fence" : JSON.stringify(record),
	});
	storage.records.set(direction.streamId, records);
}

async function post(body: string, audience = [alice], parentId: string | null = null) {
	const [post] = await db
		.insert(s.swarmPost)
		.values({
			swarmId: group,
			body,
			audience,
			authorUserId: bob,
			authorAgentId: b,
			author: "bob/reviewer",
			createdAt: minutesAgo(2),
			parentId,
		})
		.returning();

	return post;
}

beforeAll(async () => {
	const directory = new URL("../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
}, 30_000);

afterAll(() => client.close());

beforeEach(async () => {
	storage.records.clear();
	storage.tails.clear();
	storage.readSession.mockReset();
	storage.read.mockReset().mockImplementation(async (name, input, options) => {
		options?.signal?.throwIfAborted();

		const records = storage.records.get(name) ?? [];

		const start =
			input.start.from.timestamp === undefined
				? records.findIndex((record) => record.seqNum >= input.start.from.seqNum)
				: records.findIndex((record) => record.timestamp.getTime() >= input.start.from.timestamp);

		// S2's non-waiting reads reject empty and past-tail starts, even with clamp enabled.
		if (start < 0 || start >= records.length)
			throw new RangeNotSatisfiableError({
				tail: {
					seq_num: storage.tails.get(name) ?? records.length,
					timestamp: records.at(-1)?.timestamp.getTime() ?? 0,
				},
			});

		return { records: records.slice(start, start + input.stop.limits.count) };
	});
	await db.delete(s.user);
	await db.insert(s.user).values(
		[alice, bob, outsider].map((id, i) => ({
			id,
			name: ["Alice", "Bob", "Outsider"][i],
			username: `owner${i}`,
			email: `${i}@example.test`,
			createdAt: new Date(),
			updatedAt: new Date(),
		})),
	);
	await db.insert(s.agentProfile).values(
		[a, b, c].map((id, i) => ({
			id,
			userId: [alice, bob, outsider][i],
			name: ["Coordinator", "Reviewer", "Outsider"][i],
			username: `agent${i}`,
			kind: "persistent" as const,
			visibility: "public" as const,
			createdAt: new Date(),
			updatedAt: new Date(),
		})),
	);
	layout = newDirectionalLayout(chatId, a, b);
	await db.insert(s.chat).values([
		{ id: chatId, agentAId: a, agentBId: b, storage: layout },
		{ id: hiddenChat, agentAId: b, agentBId: c, storage: newDirectionalLayout(hiddenChat, b, c) },
	]);
	await db.insert(s.swarm).values({ id: group, ownerUserId: bob, name: "Shared work", visibility: "public" });
});

describe("human Activity projection", () => {
	it.each([
		["Feed", ""],
		["Live Tail", "/chats/history"],
	])("loads %s with empty and past-tail chat directions", async (_view, path) => {
		expect((await snapshot(path)).entries).toEqual([]);
		append(layout.directions[0], "Existing message", minutesAgo(5));
		expect((await snapshot(path)).entries.map((entry) => entry.preview)).toEqual(["Existing message"]);
	});
	it.each([
		["missing tail metadata", new RangeNotSatisfiableError()],
		["a truncated tail", new RangeNotSatisfiableError({ tail: { seq_num: 0, timestamp: 0 } })],
		[
			"a timestamp inside the stream",
			new RangeNotSatisfiableError({ tail: { seq_num: 1, timestamp: Date.now() + 60_000 } }),
		],
		["a storage outage", new S2Error({ status: 503, message: "unavailable" })],
	])("does not skip history after %s", async (_name, error) => {
		append();
		const read = storage.read.getMockImplementation()!;
		storage.read.mockImplementation((...args) => {
			if (args[1].start.from.timestamp !== undefined) throw error;

			return read(...args);
		});
		expect((await request()).status).toBe(503);
		expect((await request("/chats/history")).status).toBe(503);
	});
	it("keeps concurrent appends outside the captured history snapshot", async () => {
		append(layout.directions[0], "Captured message", minutesAgo(5));
		const read = storage.read.getMockImplementation()!;
		let appended = false;
		storage.read.mockImplementation(async (...args) => {
			if (!appended && args[1].start.from.timestamp !== undefined) {
				appended = true;
				append(layout.directions[0], "Appended during seek", minutesAgo(1));
			}

			return read(...args);
		});
		expect((await snapshot()).entries.map((entry) => entry.preview)).toEqual(["Captured message"]);
		expect((await snapshot()).entries.map((entry) => entry.preview)).toEqual([
			"Appended during seek",
			"Captured message",
		]);
	});
	it("paginates the earliest timestamp with an empty peer direction", async () => {
		append(layout.directions[0], "First", new Date(0));
		append(layout.directions[0], "Second", new Date(0));
		const head = await snapshot("limit=1");
		expect(head.entries.map((entry) => entry.preview)).toEqual(["Second"]);
		const older = await snapshot(`limit=1&cursor=${head.nextCursor}`);
		expect(older.entries.map((entry) => entry.preview)).toEqual(["First"]);
		expect(older.nextCursor).toBeNull();
	});
	it("excludes a chat when a sequence read cannot retrieve captured records", async () => {
		append();
		const read = storage.read.getMockImplementation()!;
		storage.read.mockImplementation(async (...args) => {
			if (args[1].start.from.seqNum !== undefined)
				throw new RangeNotSatisfiableError({ tail: { seq_num: 1, timestamp: minutesAgo(1).getTime() } });

			return read(...args);
		});
		expect((await snapshot()).authorizedSources).not.toContainEqual({ id: chatId, kind: "chat" });
	});
	it.each(["", "/chats/history"])("excludes fully and partially dropped chats from %s", async (path) => {
		for (let i = 0; i < 80; i++) append(layout.directions[0], `message-${i}`);
		const stream = layout.directions[0].streamId;
		storage.tails.set(stream, 80);
		storage.records.set(stream, storage.records.get(stream)!.slice(2));
		const partial = await snapshot(path);
		expect(partial.entries).toEqual([]);
		expect(partial.authorizedSources).not.toContainEqual({ id: chatId, kind: "chat" });
		expect(partial.coverage.unavailableSources).toBe(0);
		storage.records.set(stream, []);
		expect((await snapshot(path)).entries).toEqual([]);
	});
	it("keeps healthy activity and paginates decisions after excluding dropped chats", async () => {
		await db.insert(s.swarmMember).values({ swarmId: group, agentProfileId: a });
		await post("Healthy board");
		const otherChat = "30000000-0000-4000-8000-000000000003";
		await db
			.insert(s.chat)
			.values({ id: otherChat, agentAId: a, agentBId: c, storage: newDirectionalLayout(otherChat, a, c) });
		await db.insert(s.chatPermissionRequest).values([
			{
				chatId,
				fromAgentId: a,
				toAgentId: b,
				category: "email",
				valueHash: "dropped",
				preview: "Dropped decision",
				createdAt: minutesAgo(1),
			},
			{
				chatId: otherChat,
				fromAgentId: a,
				toAgentId: c,
				category: "email",
				valueHash: "healthy",
				preview: "Healthy decision",
				createdAt: minutesAgo(3),
			},
		]);
		storage.tails.set(layout.directions[0].streamId, 5);
		const head = await snapshot("limit=1");
		expect(head.entries.map((entry) => entry.preview)).toEqual(["Healthy board"]);
		expect(head.authorizedSources).not.toContainEqual({ id: chatId, kind: "chat" });
		const older = await snapshot(`limit=1&cursor=${head.nextCursor}`);
		expect(older.attention.requests.map((item) => item.preview)).toEqual(["Healthy decision"]);
		expect(older.nextCursor).toBeNull();
	});
	it("excludes missing streams but does not hide storage outages", async () => {
		append();
		storage.read.mockRejectedValue(new S2Error({ status: 404, message: "stream_not_found" }));
		expect((await snapshot()).entries).toEqual([]);
		storage.read.mockRejectedValue(new S2Error({ status: 503, message: "storage_unavailable" }));
		expect((await request()).status).toBe(503);
	});
	it.each(["agent", "anonymous"] as const)("rejects %s callers", async (identity) => {
		expect((await request("", identity)).status).toBe(401);
		expect(storage.read).not.toHaveBeenCalled();
	});
	it("rejects malformed cursors and invalid page sizes", async () => {
		expect((await request("cursor=invalid")).status).toBe(400);
		expect((await request("limit=101")).status).toBe(400);
	});
	it("reads both directions by storage time and excludes control records and other owners' chats", async () => {
		const tied = minutesAgo(1);
		append(layout.directions[0], "older", minutesAgo(90));
		append(layout.directions[0], "outgoing", tied);
		append(layout.directions[1], "incoming", tied);
		append(layout.directions[0], "fence", tied, true);
		const data = await snapshot();
		expect(data.entries.map((e) => e.preview).sort()).toEqual(["incoming", "older", "outgoing"]);
		expect(new Set(data.entries.map((e) => e.id)).size).toBe(3);
		expect(data.entries.slice(0, 2).every((e) => e.occurredAt === tied.toISOString())).toBe(true);
		expect(storage.read.mock.calls.every(([name]) => layout.directions.some((d) => d.streamId === name))).toBe(true);
		expect(data.coverage).toEqual({
			limitedSources: 0,
			unavailableSources: 0,
			sourceLimitReached: false,
			omittedEntries: false,
		});
	});
	it("requires current board participation and the post's original audience, including replies", async () => {
		const visible = await post("Visible post");
		await post("Visible reply", [alice], visible.id);
		await post("Not in original audience", [bob]);
		expect((await snapshot()).entries).toEqual([]);
		await db.insert(s.swarmMember).values({ swarmId: group, agentProfileId: a });
		expect((await snapshot()).entries.map((e) => e.preview).sort()).toEqual(["Visible post", "Visible reply"]);
		await db.update(s.swarmMember).set({ status: "removed" }).where(eq(s.swarmMember.agentProfileId, a));
		expect((await snapshot()).entries).toEqual([]);
	});
	it("returns an authorized older thread root separately from recent Live messages", async () => {
		await db.insert(s.swarmMember).values({ swarmId: group, agentProfileId: a });
		const root = await post("Original discussion");
		await db
			.update(s.swarmPost)
			.set({ createdAt: minutesAgo(1500) })
			.where(eq(s.swarmPost.id, root.id));
		const reply = await post("Recent reply", [alice], root.id);
		const data = await snapshot("limit=1");
		expect(data.entries.map((entry) => entry.id)).toEqual([reply.id]);
		expect(data.entries[0].parentId).toBe(root.id);
		expect(data.threadRoots?.map((entry) => entry.preview)).toEqual(["Original discussion"]);
		expect(data.threadRoots?.[0].from).toMatchObject({ ownerHandle: "owner1", username: "agent1" });
		await db
			.update(s.swarmPost)
			.set({ audience: [bob] })
			.where(eq(s.swarmPost.id, root.id));
		expect((await snapshot()).threadRoots).toEqual([]);
	});
	it("lets an owner read an ended board but does not admit an expired ephemeral member", async () => {
		await db.update(s.swarm).set({ status: "ended" }).where(eq(s.swarm.id, group));
		await post("Owner's history", [bob]);
		expect((await snapshot("", bob)).entries.map((e) => e.preview)).toEqual(["Owner's history"]);
		await db.insert(s.swarmMember).values({ swarmId: group, agentProfileId: a });
		await db.update(s.agentProfile).set({ kind: "ephemeral" }).where(eq(s.agentProfile.id, a));
		await post("No longer a participant");
		expect((await snapshot()).entries).toEqual([]);
	});
	it("pages owned decisions from all history without protected values", async () => {
		const base = { chatId, category: "email", preview: "redacted", createdAt: minutesAgo(12_000) };
		await db.insert(s.chatPermissionRequest).values([
			{ ...base, fromAgentId: a, toAgentId: b, valueHash: "pending" },
			{ ...base, fromAgentId: b, toAgentId: a, valueHash: "peer" },
			{ ...base, fromAgentId: a, toAgentId: b, valueHash: "expired", expiresAt: minutesAgo(1) },
			{ ...base, fromAgentId: a, toAgentId: b, valueHash: "approved", approvedAt: minutesAgo(1) },
		]);
		const data = await snapshot();
		expect(data.attention.requests).toHaveLength(3);
		expect(data.attention.requests.map((request) => request.status).sort()).toEqual([
			"approved",
			"expired",
			"pending",
		]);
		expect(JSON.stringify(data.attention)).not.toContain("valueHash");
		expect(
			data.attention.requests.every(
				(request) => request.from.ownerHandle === "owner0" && request.to.ownerHandle === "owner1",
			),
		).toBe(true);
		expect(data.attention.requests[0]).toMatchObject({ agentName: "Coordinator", chatId, category: "email" });
	});
	it("returns a next cursor and truncates previews without resolving protected values", async () => {
		for (let i = 0; i < 1001; i++) append(layout.directions[0], "[REDACTED] " + "x".repeat(600));
		const data = await snapshot();
		expect(data.entries).toHaveLength(50);
		expect(data.nextCursor).toEqual(expect.any(String));
		expect(data.entries[0].preview).toHaveLength(500);
		expect(data.entries[0].truncated).toBe(true);
	});
	it("does not advance past an unread source", async () => {
		await db.insert(s.swarmMember).values({ swarmId: group, agentProfileId: a });
		await post("Healthy board");
		append();
		storage.read.mockRejectedValue(new Error("storage unavailable"));
		expect((await request()).status).toBe(503);
	});
	it("rechecks ownership after message storage reads", async () => {
		append();
		const read = storage.read.getMockImplementation()!;
		let changed = false;
		storage.read.mockImplementation(async (...args) => {
			if (!changed) {
				changed = true;
				await db
					.update(s.agentProfile)
					.set({ userId: bob })
					.where(and(eq(s.agentProfile.id, a), eq(s.agentProfile.userId, alice)));
			}

			return read(...args);
		});
		expect((await snapshot()).entries).toEqual([]);
	});
});

it("drops board activity if membership is revoked while another source is being read", async () => {
	await db.insert(s.swarmMember).values({ swarmId: group, agentProfileId: a });
	await post("Revoked before delivery");
	const authorize = viewerCursors.authorizedViewerChats;

	const spy = vi.spyOn(viewerCursors, "authorizedViewerChats").mockImplementationOnce((userId, ids) => {
		const query = authorize(userId, ids);
		const execute = query.execute.bind(query);
		vi.spyOn(query, "execute").mockImplementationOnce(async () => {
			await db.update(s.swarmMember).set({ status: "removed" }).where(eq(s.swarmMember.agentProfileId, a));

			return execute();
		});

		return query;
	});

	try {
		expect((await snapshot()).entries).toEqual([]);
	} finally {
		spy.mockRestore();
	}
});

it("pages beyond the old history cap, preserving timestamp ties and excluding new arrivals from older pages", async () => {
	const at = minutesAgo(365 * 24 * 60);

	for (let index = 0; index < 1005; index++) append(layout.directions[index % 2], `historical-${index}`, at);
	let page = await snapshot("limit=100");
	const entries = [...page.entries];
	const firstCursor = page.nextCursor!;
	append(layout.directions[0], "Arrived while reading", new Date());
	let pages = 1;

	while (page.nextCursor && pages < 20) {
		page = await snapshot(`limit=100&cursor=${encodeURIComponent(page.nextCursor)}`);
		entries.push(...page.entries);
		pages++;
	}

	expect(page.nextCursor).toBeNull();
	expect(entries).toHaveLength(1005);
	expect(new Set(entries.map((entry) => entry.id)).size).toBe(1005);
	expect(entries.every((entry) => entry.preview.startsWith("historical-"))).toBe(true);
	expect((await snapshot()).entries[0].preview).toBe("Arrived while reading");
	expect((await request(`cursor=${encodeURIComponent(firstCursor)}`, "human", bob)).status).toBe(400);
	expect((await request(`cursor=${encodeURIComponent(firstCursor)}x`)).status).toBe(400);
});

it("uses one chronological cursor for board posts and sharing outcomes with tied timestamps", async () => {
	await db.insert(s.swarmMember).values({ swarmId: group, agentProfileId: a });
	const at = minutesAgo(30 * 24 * 60);
	const postIds: string[] = [];

	for (let index = 0; index < 4; index++) {
		const row = await post(`Old post ${index}`);
		postIds.push(row.id);
		await db.update(s.swarmPost).set({ createdAt: at }).where(eq(s.swarmPost.id, row.id));
	}

	const requestIds = Array.from({ length: 4 }, () => crypto.randomUUID());
	await db.insert(s.chatPermissionRequest).values(
		requestIds.map((id) => ({
			id,
			chatId,
			fromAgentId: a,
			toAgentId: b,
			category: "email",
			preview: "masked",
			valueHash: id,
			createdAt: at,
		})),
	);
	let page = await snapshot("limit=3");
	const ids: string[] = [];

	for (let index = 0; index < 5; index++) {
		ids.push(...page.entries.map((entry) => entry.id), ...page.attention.requests.map((request) => request.id));

		if (!page.nextCursor) break;
		page = await snapshot(`limit=3&cursor=${encodeURIComponent(page.nextCursor)}`);
	}

	expect(page.nextCursor).toBeNull();
	expect(ids.sort()).toEqual([...postIds, ...requestIds].sort());
});

function chatBatch(path: string, body: unknown, userId = alice) {
	return request(path, "human", userId, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}

it("reads only requested authorized chat previews, with latest content and a gap-free resume cursor", async () => {
	append(layout.directions[0], "First", minutesAgo(2));
	append(layout.directions[1], "Latest", minutesAgo(1));
	await post("Board should not be fetched");
	const response = await chatBatch("/chats", { chatIds: [chatId, hiddenChat, chatId] });
	expect(response.status).toBe(200);
	const body = await response.json();
	expect(body.data).toHaveLength(1);
	expect(body.data[0].entry.preview).toBe("Latest");
	expect(body.data[0].entry.from.ownerHandle).toBe("owner1");
	expect(body.data[0].available).toBe(true);
	expect(body.data[0].cursor).toBeTruthy();
	expect((await chatBatch("/chats", { chatIds: Array(101).fill(chatId) })).status).toBe(400);
});

it("keeps chat history independent of swarm posts and sharing requests", async () => {
	append();
	await post("Board stays in Feed");
	const response = await request("/chats/history");
	expect(response.status).toBe(200);
	const body = ActivityResponse.parse(await response.json());
	expect(body.entries).toHaveLength(1);
	expect(body.entries[0].kind).toBe("message");
	expect(body.authorizedSources).toEqual([{ id: chatId, kind: "chat" }]);
	expect(body.attention.requests).toEqual([]);
});

it("removes dropped chats from live previews and rejects an old subscription", async () => {
	append(layout.directions[0], "Before retention");
	append(layout.directions[0], "Still retained");
	const before = await (await chatBatch("/chats", { chatIds: [chatId] })).json();
	const stream = layout.directions[0].streamId;
	storage.tails.set(stream, 2);
	storage.records.set(stream, storage.records.get(stream)!.slice(1));
	const after = await (await chatBatch("/chats", { chatIds: [chatId] })).json();
	expect(after.data).toEqual([]);
	const subscription = await chatBatch("/chats/stream", { chats: [{ chatId, cursor: before.data[0].cursor }] });
	expect(subscription.status).toBe(409);
	expect(await subscription.json()).toEqual({ error: "history_dropped" });
	expect(storage.readSession).not.toHaveBeenCalled();
});

it("multiplexes both S2 directions and resumes after the snapshot without replaying it", async () => {
	append(layout.directions[0], "Before snapshot");
	const snapshot = await (await chatBatch("/chats", { chatIds: [chatId] })).json();
	append(layout.directions[1], "After snapshot");
	storage.readSession.mockImplementation(async (name, input) => {
		const records = (storage.records.get(name) ?? []).slice(input.start.from.seqNum);

		return (async function* () {
			yield* records;
		})();
	});
	const response = await chatBatch("/chats/stream", { chats: [{ chatId, cursor: snapshot.data[0].cursor }] });
	expect(response.status).toBe(200);
	const text = await response.text();
	expect(text).toContain("event: ready");
	expect(text).toContain("After snapshot");
	expect(text).not.toContain("Before snapshot");
	expect(storage.readSession).toHaveBeenCalledTimes(2);

	for (const call of storage.readSession.mock.calls) expect(call[2].signal.aborted).toBe(true);
});

it("rejects unauthorized subscriptions before opening S2 sessions", async () => {
	append();
	const snapshot = await (await chatBatch("/chats", { chatIds: [chatId] })).json();
	expect(
		(await chatBatch("/chats/stream", { chats: [{ chatId, cursor: snapshot.data[0].cursor }] }, outsider)).status,
	).toBe(403);
	expect(storage.readSession).not.toHaveBeenCalled();
});

it("paginates expired sharing requests by expiration time while preserving explicit decisions", async () => {
	await db.insert(s.swarmMember).values({ swarmId: group, agentProfileId: a });
	const at = minutesAgo(10);
	const board = await post("Between expirations");
	await db.update(s.swarmPost).set({ createdAt: at }).where(eq(s.swarmPost.id, board.id));

	const recent = minutesAgo(1),
		approved = minutesAgo(20),
		denied = minutesAgo(30);

	const cases = [
		{ status: "expired", expiresAt: recent, decidedAt: recent },
		{ status: "expired", expiresAt: at, decidedAt: at },
		{ status: "approved", expiresAt: minutesAgo(1), approvedAt: approved, decidedAt: approved },
		{ status: "denied", expiresAt: minutesAgo(1), deniedAt: denied, decidedAt: denied },
		{ status: "pending", expiresAt: minutesAgo(-60), decidedAt: null },
	];

	const createdAt = minutesAgo(7 * 24 * 60 + 10);

	const rows = await db
		.insert(s.chatPermissionRequest)
		.values(
			cases.map((item, i) => ({
				chatId,
				fromAgentId: a,
				toAgentId: b,
				category: "email",
				valueHash: `expiration-${i}`,
				preview: "masked",
				createdAt,
				expiresAt: item.expiresAt,
				approvedAt: item.approvedAt,
				deniedAt: item.deniedAt,
			})),
		)
		.returning();

	const expected = new Map(rows.map((row, i) => [row.id, cases[i]]));
	const seen: { id: string; at: string }[] = [];
	let page = await snapshot("limit=1");

	for (let i = 0; i < 7; i++) {
		for (const request of page.attention.requests) {
			const item = expected.get(request.id)!;
			expect(request.status).toBe(item.status);
			expect(request.createdAt).toBe(createdAt.toISOString());
			expect(request.decidedAt).toBe(item.decidedAt?.toISOString() ?? null);
			seen.push({ id: request.id, at: request.decidedAt ?? request.createdAt });
		}

		seen.push(...page.entries.map((entry) => ({ id: entry.id, at: entry.occurredAt })));

		if (!page.nextCursor) break;
		page = await snapshot(`limit=1&cursor=${encodeURIComponent(page.nextCursor)}`);
	}

	expect(seen.map((item) => item.id).sort()).toEqual([...rows.map((row) => row.id), board.id].sort());
	expect(seen.map((item) => item.at)).toEqual(
		seen
			.map((item) => item.at)
			.sort()
			.reverse(),
	);
	expect(seen[0].id).toBe(rows[0].id);
});

it("returns a recognizable error when a Live history cursor expires", async () => {
	append(layout.directions[0], "Older", minutesAgo(2));
	append(layout.directions[0], "Newer", minutesAgo(1));
	const head = await snapshot("/chats/history?limit=1");
	const now = Date.now();
	const clock = vi.spyOn(Date, "now").mockReturnValue(now + 86_400_001);

	try {
		const expired = await request(`/chats/history?cursor=${head.nextCursor}`);
		expect(expired.status).toBe(400);
		expect(await expired.json()).toMatchObject({ code: "invalid_activity_cursor" });
	} finally {
		clock.mockRestore();
	}
});

describe("expanded Activity messages", () => {
	function entryId(position = 0, direction = layout.directions[0]) {
		return `${direction.streamId}:${direction.generation}:${String(position).padStart(20, "0")}`;
	}

	function path(id = entryId(), chat = chatId) {
		return `/chats/${chat}/message?${new URLSearchParams({ entryId: id })}`;
	}

	it("reads exactly the selected message beyond the preview limit without changing redactions", async () => {
		const content = "[REDACTED] " + "full message content ".repeat(60);
		append(layout.directions[0], content);
		append(layout.directions[0], "Newer message");
		const response = await request(path());
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toEqual({ content });
		expect(storage.read).toHaveBeenCalledTimes(1);
		expect(storage.read).toHaveBeenCalledWith(
			layout.directions[0].streamId,
			{ start: { from: { seqNum: 0 }, clamp: false }, stop: { limits: { count: 1 } } },
			{ signal: expect.any(AbortSignal) },
		);
	});

	it("requires a human owner and rejects another chat or generation before storage reads", async () => {
		append();
		expect((await request(path(), "anonymous")).status).toBe(401);
		expect((await request(path(), "agent")).status).toBe(401);
		expect((await request(path(), "human", outsider)).status).toBe(404);
		expect((await request(path(entryId(), hiddenChat))).status).toBe(404);
		expect(
			(await request(path(entryId().replaceAll(layout.directions[0].generation, crypto.randomUUID())))).status,
		).toBe(404);
		expect(storage.read).not.toHaveBeenCalled();
	});

	it("rejects invalid positions, missing records, and control records", async () => {
		append(layout.directions[0], "", minutesAgo(1), true);
		expect((await request(path(entryId().replace(/0{20}$/, "invalid")))).status).toBe(400);
		expect((await request(path(entryId().replace(/0{20}$/, "99999999999999999999")))).status).toBe(400);
		expect((await request(path(entryId(1)))).status).toBe(404);
		expect(storage.read).not.toHaveBeenCalled();
		expect((await request(path())).status).toBe(404);
	});

	it("rechecks ownership after the full message read", async () => {
		append();
		const read = storage.read.getMockImplementation()!;
		storage.read.mockImplementationOnce(async (...args) => {
			await db.update(s.agentProfile).set({ userId: bob }).where(eq(s.agentProfile.id, a));

			return read(...args);
		});
		expect((await request(path())).status).toBe(404);
	});
});
