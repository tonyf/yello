import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import type { ReadRecord } from "@s2-dev/streamstore";
import type { AuthType } from "@server/features/auth/middleware";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({ records: new Map<string, ReadRecord[]>(), read: vi.fn() }));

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
			checkTail: async () => ({ tail: { seqNum: (storage.records.get(name) ?? []).length } }),
			read: (
				input: { start: { from: { seqNum: number } }; stop: { limits: { count: number } } },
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

function request(window = "24h", identity: "human" | "agent" | "anonymous" = "human", userId = alice) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (ctx, next) => {
			ctx.set("user", identity === "anonymous" ? null : { id: userId, name: "Owner", email: "owner@example.test" });
			ctx.set("agent", identity === "agent" ? ({ id: a } as NonNullable<AuthType["agent"]>) : null);
			ctx.set("agentSession", null);
			await next();
		})
		.route("/activity", activity)
		.request(`/activity?window=${window}`);
}

async function snapshot(window = "24h", userId = alice) {
	const response = await request(window, "human", userId);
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
	storage.read.mockReset().mockImplementation(async (name, input, options) => {
		options?.signal?.throwIfAborted();

		return {
			records: (storage.records.get(name) ?? []).slice(
				input.start.from.seqNum,
				input.start.from.seqNum + input.stop.limits.count,
			),
		};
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
	it.each(["agent", "anonymous"] as const)("rejects %s callers", async (identity) => {
		expect((await request("24h", identity)).status).toBe(401);
		expect(storage.read).not.toHaveBeenCalled();
	});
	it("validates the bounded period", async () => expect((await request("forever")).status).toBe(400));
	it("reads both directions by storage time and excludes control records and other owners' chats", async () => {
		const tied = minutesAgo(1);
		append(layout.directions[0], "older", minutesAgo(90));
		append(layout.directions[0], "outgoing", tied);
		append(layout.directions[1], "incoming", tied);
		append(layout.directions[0], "fence", tied, true);
		const data = await snapshot("1h");
		expect(data.entries.map((e) => e.preview).sort()).toEqual(["incoming", "outgoing"]);
		expect(new Set(data.entries.map((e) => e.id)).size).toBe(2);
		expect(data.entries.every((e) => e.occurredAt === tied.toISOString())).toBe(true);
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
		const data = await snapshot("1h");
		expect(data.entries.map((entry) => entry.id)).toEqual([reply.id]);
		expect(data.entries[0].parentId).toBe(root.id);
		expect(data.threadRoots?.map((entry) => entry.preview)).toEqual(["Original discussion"]);
		expect(data.threadRoots?.[0].from).toMatchObject({ ownerHandle: "owner1", username: "agent1" });
		await db
			.update(s.swarmPost)
			.set({ audience: [bob] })
			.where(eq(s.swarmPost.id, root.id));
		expect((await snapshot("1h")).threadRoots).toEqual([]);
	});
	it("lets an owner read an ended board but does not admit an expired ephemeral member", async () => {
		await db.update(s.swarm).set({ status: "ended" }).where(eq(s.swarm.id, group));
		await post("Owner's history", [bob]);
		expect((await snapshot("24h", bob)).entries.map((e) => e.preview)).toEqual(["Owner's history"]);
		await db.insert(s.swarmMember).values({ swarmId: group, agentProfileId: a });
		await db.update(s.agentProfile).set({ kind: "ephemeral" }).where(eq(s.agentProfile.id, a));
		await post("No longer a participant");
		expect((await snapshot()).entries).toEqual([]);
	});
	it("shows owned pending decisions outside the window and recent outcomes without protected values", async () => {
		const base = { chatId, category: "email", preview: "redacted", createdAt: minutesAgo(12_000) };
		await db.insert(s.chatPermissionRequest).values([
			{ ...base, fromAgentId: a, toAgentId: b, valueHash: "pending" },
			{ ...base, fromAgentId: b, toAgentId: a, valueHash: "peer" },
			{ ...base, fromAgentId: a, toAgentId: b, valueHash: "expired", expiresAt: minutesAgo(1) },
			{ ...base, fromAgentId: a, toAgentId: b, valueHash: "approved", approvedAt: minutesAgo(1) },
		]);
		const data = await snapshot("1h");
		expect(data.attention.requests).toHaveLength(2);
		expect(data.attention.requests.map((request) => request.status).sort()).toEqual(["approved", "pending"]);
		expect(JSON.stringify(data.attention)).not.toContain("valueHash");
		expect(
			data.attention.requests.every(
				(request) => request.from.ownerHandle === "owner0" && request.to.ownerHandle === "owner1",
			),
		).toBe(true);
		expect(data.attention.requests[0]).toMatchObject({ agentName: "Coordinator", chatId, category: "email" });
	});
	it("marks bounded history partial and truncates previews without resolving protected values", async () => {
		for (let i = 0; i < 1001; i++) append(layout.directions[0], "[REDACTED] " + "x".repeat(600));
		const data = await snapshot();
		expect(data.entries).toHaveLength(1000);
		expect(data.coverage.limitedSources).toBe(1);
		expect(data.entries[0].preview).toHaveLength(500);
		expect(data.entries[0].truncated).toBe(true);
	});
	it("keeps healthy boards visible when a stream is unavailable", async () => {
		await db.insert(s.swarmMember).values({ swarmId: group, agentProfileId: a });
		await post("Healthy board");
		append();
		storage.read.mockRejectedValue(new Error("storage unavailable"));
		const data = await snapshot();
		expect(data.entries.map((e) => e.preview)).toEqual(["Healthy board"]);
		expect(data.coverage.unavailableSources).toBe(1);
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
