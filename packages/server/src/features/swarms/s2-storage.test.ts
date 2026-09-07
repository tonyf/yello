import { describe, expect, it, vi } from "vitest";

vi.mock("@server/db", () => ({ db: {} }));

import type { SwarmImportEntry } from "@server/features/streams/records";
import { restoreSnapshot, writeSnapshot } from "@server/features/streams/snapshots";
import { MemoryStream } from "@server/features/streams/testing";
import type { SourceDescriptor } from "@server/protocol/streams";
import { importLegacySwarm } from "./migration";
import { createSwarmReplica } from "./replica";
import { decodeSwarmState, encodeSwarmState } from "./snapshots";
import { pagePosts } from "./store";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const source: SourceDescriptor = { kind: "swarm", id: id(1), generation: id(2) };
const timestamp = "2026-09-06T00:00:00.000Z";
function post(n: number): SwarmImportEntry {
	return {
		type: "post",
		post: {
			id: id(n),
			swarmId: source.id,
			parentId: null,
			authorUserId: id(3),
			authorAgentId: null,
			author: "Owner",
			body: `Post ${n}`,
			audience: [id(3)],
			createdAt: timestamp,
		},
	};
}
describe("S2 swarm import and recovery", () => {
	it("retries an interrupted baseline import and retains original ordering and notification recipients", async () => {
		const log = new MemoryStream();
		const entries: SwarmImportEntry[] = [
			post(10),
			post(11),
			{
				type: "brief",
				brief: {
					swarmId: source.id,
					body: "The actual latest legacy brief",
					revision: 7,
					author: "Owner",
					audience: [id(3)],
					updatedAt: timestamp,
				},
			},
			{
				type: "notification",
				notification: {
					id: id(20),
					swarmId: source.id,
					recipientUserId: id(3),
					recipientAgentId: id(4),
					kind: "post",
					postId: id(10),
					actor: "Owner",
					createdAt: timestamp,
					readAt: null,
				},
			},
		];
		const run = () =>
			importLegacySwarm({ replica: createSwarmReplica(log, source), source, importId: id(5), entries });
		log.loseNextReceipt = true;
		const manifest = await run(),
			length = log.rows.length;
		expect(await run()).toBe(manifest);
		expect(log.rows).toHaveLength(length);
		const replica = createSwarmReplica(log, source);
		await replica.fresh();
		expect(replica.inspect((s) => s.brief?.revision)).toBe(7);
		expect(replica.inspect((s) => [...s.notifications.values()])).toMatchObject([
			{ recipientUserId: id(3), recipientAgentId: id(4) },
		]);
		const page = replica.inspect((s) =>
			pagePosts(s, { userId: id(3), parentId: null, page: 1, order: "newest", limit: 1 }),
		);
		expect(page.posts[0]?.id).toBe(id(11));
		expect(page.hasMore).toBe(true);
		const hint = await writeSnapshot({ replica, source, encode: encodeSwarmState });
		const restored = await restoreSnapshot({ backend: log, source, hint, decode: decodeSwarmState });
		expect(restored?.state.posts.size).toBe(2);
		expect(restored?.state.completedImports.get(id(5))).toBe(manifest);
	});
	it("rejects mutated legacy data on an operator retry", async () => {
		const log = new MemoryStream();
		await importLegacySwarm({
			replica: createSwarmReplica(log, source),
			source,
			importId: id(5),
			entries: [post(10)],
		});
		await expect(
			importLegacySwarm({ replica: createSwarmReplica(log, source), source, importId: id(5), entries: [post(11)] }),
		).rejects.toThrow("changed");
	});
	it("does not expose a baseline whose post belongs to another source", async () => {
		const log = new MemoryStream(),
			replica = createSwarmReplica(log, source),
			entry = post(10);
		if (entry.type !== "post") throw new Error("fixture");
		entry.post.swarmId = id(99);
		await expect(importLegacySwarm({ replica, source, importId: id(5), entries: [entry] })).rejects.toMatchObject({
			code: "stream_format_error",
		});
		expect(replica.inspect((s) => s.posts.size)).toBe(0);
	});
});

it("indexes recipients separately and bounds dismissal queries and repeated polls", async () => {
	const { indexNotifications, readNotificationInbox, recipientKey } = await import("./notifications");
	const notifications = Array.from({ length: 2000 }, (_, n) => ({
		id: id(100 + n),
		swarmId: source.id,
		recipientUserId: id(n < 1000 ? 3 : 9),
		recipientAgentId: null,
		kind: "post" as const,
		postId: id(10),
		actor: "Owner",
		createdAt: timestamp,
		readAt: null,
	}));
	const inboxes = indexNotifications(notifications);
	const inbox = inboxes.get(recipientKey({ userId: id(3), agentId: null }));
	const queries: string[][] = [];
	const read = async (ids: string[]) => {
		queries.push(ids);
		expect(ids.length).toBeLessThanOrEqual(101);
		return new Set(ids.filter((key) => key !== id(1099)));
	};
	expect(await readNotificationInbox(inbox, read)).toMatchObject([{ id: id(1099) }]);
	expect(queries.flat()).toHaveLength(1000);
	queries.length = 0;
	expect(await readNotificationInbox(inbox, read)).toMatchObject([{ id: id(1099) }]);
	expect(queries).toEqual([[id(1099)]]);
	expect(inboxes.get(recipientKey({ userId: id(9), agentId: null }))?.size).toBe(1000);
});

it("restores an oversized board and pages replies without scanning unrelated posts", async () => {
	const log = new MemoryStream();
	const entries = Array.from({ length: 80 }, (_, i) => {
		const entry = post(100 + i);
		if (entry.type === "post") entry.post.body = "x".repeat(20000);
		return entry;
	});
	const reply = post(200);
	if (reply.type === "post") reply.post.parentId = id(100);
	entries.push(reply);
	const replica = createSwarmReplica(log, source);
	await importLegacySwarm({ replica, source, importId: id(5), entries });
	const coversBefore = replica.nextSeqNum;
	const hint = await writeSnapshot({ replica, source, encode: encodeSwarmState });
	expect(hint).not.toBeNull();
	log.head = Number(coversBefore);
	const restored = await restoreSnapshot({ backend: log, source, hint, decode: decodeSwarmState });
	expect(restored?.state.posts.size).toBe(81);
	if (!restored) throw new Error("Missing restored board");
	restored.state.posts.values = () => {
		throw new Error("Unexpected full board scan");
	};
	expect(
		pagePosts(restored.state, { userId: id(3), parentId: id(100), page: 1, order: "oldest", limit: 3 }),
	).toMatchObject({ posts: [{ id: id(200) }], hasMore: false });
});
