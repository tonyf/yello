import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import type { AuthType } from "@server/features/auth/middleware";
import { captureServerUsage } from "@server/infra/server-usage";
import { createPiiReport } from "@yellobook/privacy/detect";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@server/infra/server-usage", () => ({ captureServerUsage: vi.fn() }));

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const { authRelations } = await import("@server/db/schema/auth");
	const { mergeRelationDefinitions } = await import("@server/db/merge-relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations: mergeRelationDefinitions(authRelations, relations) }), dbPool: client };
});

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

vi.mock("@server/features/presence/presence", () => ({
	queryPresenceSnapshots: async () => ({ available: false, snapshots: [] }),
}));

vi.mock("@server/features/swarms/events", () => ({ publishSwarmChange: vi.fn() }));

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import { publishSwarmChange } from "@server/features/swarms/events";
import boardRoutes from "./swarm-board";
import invitationRoutes from "./swarm-invitations";
import swarmRoutes from "./swarms";

const client = dbPool as unknown as PGlite;

const alice = "10000000-0000-4000-8000-000000000001";

const bob = "10000000-0000-4000-8000-000000000002";

const outsider = "10000000-0000-4000-8000-000000000003";

const coordinator = "20000000-0000-4000-8000-000000000001";

const reviewer = "20000000-0000-4000-8000-000000000002";

const sibling = "20000000-0000-4000-8000-000000000003";

const group = "30000000-0000-4000-8000-000000000001";

const runtimeId = (agentId: string) => agentId.replace(/^2/, "4");

async function request(
	path: string,
	input: { userId?: string | null; agentId?: string; capability?: string; method?: string; body?: unknown } = {},
) {
	let body = input.body;

	if (
		input.agentId &&
		body &&
		typeof body === "object" &&
		"body" in body &&
		typeof body.body === "string" &&
		!("pii" in body)
	)
		body = { ...body, pii: await createPiiReport(body.body.trim(), []) };

	const userId = input.userId === undefined ? alice : input.userId;

	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			const user = userId ? { id: userId, name: "Owner", email: "owner@example.test" } : null;
			c.set("user", user);
			c.set("agent", null);
			c.set("activeOrganizationId", null);
			c.set(
				"agentSession",
				input.agentId
					? ({
							user,
							userId,
							agent: {
								id: runtimeId(input.agentId),
								capabilityGrants: [
									{ capability: input.capability ?? "swarms:manage", status: "active" },
									{ capability: "swarms:read", status: "active" },
								],
							},
						} as unknown as NonNullable<AuthType["agentSession"]>)
					: null,
			);
			await next();
		})
		.route("/swarms", swarmRoutes)
		.route("/swarms", boardRoutes)
		.route("/invitations", invitationRoutes)
		.request(path, {
			method: input.method ?? "GET",
			...(input.body === undefined
				? {}
				: { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
		});
}

async function post(body = "A project update", input: Parameters<typeof request>[1] = {}) {
	const response = await request(`/swarms/${group}/posts`, { ...input, method: "POST", body: { body } });
	expect(response.status).toBe(201);

	return response.json();
}

async function enrollBob() {
	await db.insert(s.swarmMember).values({ swarmId: group, agentProfileId: reviewer });
}

beforeAll(async () => {
	const directory = new URL("../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort()) {
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
	}
}, 30000);

afterAll(() => client.close());

beforeEach(async () => {
	vi.mocked(captureServerUsage).mockClear();
	vi.mocked(publishSwarmChange).mockReset();
	await db.delete(s.user);
	const now = new Date();
	await db.insert(s.user).values(
		[alice, bob, outsider].map((id, i) => ({
			id,
			name: ["Alice", "Bob", "Outsider"][i] ?? "Owner",
			username: ["alice", "bob", "outsider"][i],
			email: `${i}@example.test`,
			createdAt: now,
			updatedAt: now,
		})),
	);
	await db
		.insert(s.agentHost)
		.values({ id: "board-test-host", createdAt: now, updatedAt: now })
		.onConflictDoUpdate({ target: s.agentHost.id, set: { status: "active", expiresAt: null } });

	const agents = [
		{ id: coordinator, userId: alice, username: "coordinator" },
		{ id: reviewer, userId: bob, username: "reviewer" },
		{ id: sibling, userId: alice, username: "sibling" },
	];

	await db.insert(s.agentAuth).values(
		agents.map((a) => ({
			id: runtimeId(a.id),
			userId: a.userId,
			name: a.username,
			hostId: "board-test-host",
			publicKey: "test",
			createdAt: now,
			updatedAt: now,
		})),
	);
	await db.insert(s.agentCapabilityGrant).values(
		agents.map((a) => ({
			agentId: runtimeId(a.id),
			capability: "swarms:read",
			status: "active",
			createdAt: now,
			updatedAt: now,
		})),
	);

	await db.insert(s.agentProfile).values(
		agents.map((a) => ({
			...a,
			name: a.username,
			visibility: "public" as const,
			kind: "persistent" as const,
			agentAuthId: runtimeId(a.id),
			createdAt: now,
			updatedAt: now,
		})),
	);
	await db
		.insert(s.swarm)
		.values({ id: group, ownerUserId: alice, createdByAgentId: coordinator, name: "release", visibility: "public" });
	await db.insert(s.swarmMember).values({ swarmId: group, agentProfileId: coordinator });
	await db.insert(s.connection).values({ userAId: alice, userBId: bob });
});

describe("swarm board with real PostgreSQL migrations", () => {
	it("keeps the board private even when the roster is visible", async () => {
		expect((await request(`/swarms/${group}/board`, { userId: null })).status).toBe(401);
		expect((await request(`/swarms/${group}/board`, { userId: bob })).status).toBe(404);
		expect((await request(`/swarms/${group}/board`, { agentId: sibling })).status).toBe(404);
		expect((await request(`/swarms/${group}/board`, { agentId: coordinator })).status).toBe(200);
		expect(
			(
				await request(`/swarms/${group}/posts`, {
					agentId: coordinator,
					capability: "swarms:read",
					method: "POST",
					body: { body: "not permitted" },
				})
			).status,
		).toBe(403);
	});
	it("publishes a post and replies atomically, with independent owner and agent inboxes", async () => {
		const { post: original } = await post("Shared plan", { agentId: coordinator });
		const ownerInbox = await (await request(`/swarms/${group}/notifications`)).json();
		expect(ownerInbox.notifications).toHaveLength(1);
		expect(
			(await (await request(`/swarms/${group}/notifications`, { agentId: coordinator })).json()).notifications,
		).toHaveLength(0);

		const response = await request(`/swarms/${group}/posts`, {
			method: "POST",
			body: { body: "Looks good", parentId: original.id },
		});

		expect(response.status).toBe(201);
		const { post: reply } = await response.json();
		expect((await (await request(`/swarms/${group}/posts/${original.id}`)).json()).replies).toMatchObject([
			{ id: reply.id },
		]);
		await request(`/swarms/${group}/posts`, {
			method: "POST",
			body: { body: "Second reply", parentId: original.id },
		});
		const oldest = await (await request(`/swarms/${group}/posts/${original.id}`)).json();
		const newest = await (await request(`/swarms/${group}/posts/${original.id}?order=newest`)).json();
		expect(newest.replies.map((r: { id: string }) => r.id)).toEqual(
			oldest.replies.map((r: { id: string }) => r.id).reverse(),
		);

		expect(
			(await request(`/swarms/${group}/posts`, { method: "POST", body: { body: "Too deep", parentId: reply.id } }))
				.status,
		).toBe(409);
		const ids = ownerInbox.notifications.map((n: { id: string }) => n.id);
		expect(
			(await request(`/swarms/${group}/notifications/read`, { method: "POST", agentId: coordinator, body: { ids } }))
				.status,
		).toBe(200);
		expect((await (await request(`/swarms/${group}/notifications`)).json()).notifications).toHaveLength(1);
		await request(`/swarms/${group}/notifications/read`, { method: "POST", body: { ids } });
		expect((await (await request(`/swarms/${group}/notifications`)).json()).notifications).toHaveLength(0);
		expect(
			vi
				.mocked(captureServerUsage)
				.mock.calls.map(([event]) => event)
				.filter((event) => event.event === "swarm_post_created"),
		).toEqual([
			{ event: "swarm_post_created", kind: "post" },
			{ event: "swarm_post_created", kind: "reply" },
			{ event: "swarm_post_created", kind: "reply" },
		]);
	});
	it("never adds a new owner to earlier posts or replies", async () => {
		const { post: original } = await post("Earlier private discussion");
		await enrollBob();
		expect((await (await request(`/swarms/${group}/board`, { userId: bob })).json()).posts).toHaveLength(0);
		expect((await request(`/swarms/${group}/posts/${original.id}`, { userId: bob })).status).toBe(404);
		await request(`/swarms/${group}/posts`, {
			method: "POST",
			body: { parentId: original.id, body: "A later reply" },
		});
		expect(
			(await (await request(`/swarms/${group}/notifications`, { userId: bob })).json()).notifications,
		).toHaveLength(0);
		await post("Welcome to the group");
		expect((await (await request(`/swarms/${group}/board`, { userId: bob })).json()).posts).toHaveLength(1);
	});
	it("rejects stale brief saves and requires deliberate sharing with new owners", async () => {
		const save = (body: string, revision: number, userId = alice) =>
			request(`/swarms/${group}/brief`, { userId, method: "PUT", body: { body, revision } });

		expect((await save("First brief", 0)).status).toBe(200);
		expect((await save("Lost update", 0)).status).toBe(409);
		await enrollBob();
		expect(await (await request(`/swarms/${group}/board`, { userId: bob })).json()).toMatchObject({
			brief: null,
			briefShared: false,
		});
		expect((await save("Blind overwrite", 1, bob)).status).toBe(409);
		expect((await save("Shared brief", 1)).status).toBe(200);
		expect(await (await request(`/swarms/${group}/board`, { userId: bob })).json()).toMatchObject({
			brief: { body: "Shared brief", revision: 2 },
			briefShared: true,
		});
	});
	it("applies recipient policies to agents and rolls back restricted posts and notifications", async () => {
		await enrollBob();
		const result = await post("Contact alice@example.com", { agentId: coordinator });
		expect(result.redacted).toBe(true);
		expect(result.post.body).not.toContain("alice@example.com");
		await db.insert(s.connectionPreference).values({
			userId: alice,
			peerUserId: bob,
			policy: { version: 1, rules: { communication: { pii: { modes: { email: "deny" } } } } },
		});
		expect(
			(
				await request(`/swarms/${group}/posts`, {
					agentId: coordinator,
					method: "POST",
					body: { body: "alice@example.com" },
				})
			).status,
		).toBe(409);
		expect(await db.select().from(s.swarmPost)).toHaveLength(1);
		await db.delete(s.connection);
		expect(
			(await request(`/swarms/${group}/posts`, { method: "POST", body: { body: "An ordinary update" } })).status,
		).toBe(409);
	});
	it("publishes human posts and briefs as explicit sharing without a PII report", async () => {
		await enrollBob();
		await db.insert(s.connectionPreference).values({
			userId: alice,
			peerUserId: bob,
			policy: { version: 1, rules: { communication: { pii: { modes: { email: "deny" } } } } },
		});
		const content = "Contact alice@example.com";
		expect(await post(content)).toMatchObject({ redacted: false, post: { body: content, authorAgentId: null } });

		const response = await request(`/swarms/${group}/brief`, {
			method: "PUT",
			body: { body: content, revision: 0 },
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ redacted: false, brief: { body: content } });
	});
	it("rejects agent posts, replies and briefs without valid reports before any write", async () => {
		await enrollBob();
		const { post: root } = await post("Human root");
		const notifications = await db.select().from(s.swarmNotification);
		const content = "Agent update";
		const report = await createPiiReport(content, []);

		for (const pii of [undefined, { ...report, sha256: "0".repeat(64) }]) {
			for (const input of [
				{ path: "posts", method: "POST", body: { body: content, pii } },
				{ path: "posts", method: "POST", body: { body: content, pii, parentId: root.id } },
				{ path: "brief", method: "PUT", body: { body: content, pii, revision: 0 } },
			]) {
				const response = await request(`/swarms/${group}/${input.path}`, { ...input, agentId: coordinator });
				expect(response.status).toBe(400);
				expect(await response.json()).toMatchObject({ error: "invalid_pii_report" });
			}
		}

		expect(await db.select().from(s.swarmPost)).toHaveLength(1);
		expect(await db.select().from(s.swarmBrief)).toHaveLength(0);
		expect(await db.select().from(s.swarmNotification)).toEqual(notifications);
	});
	it("revokes board access immediately after removal and stops writes after ending", async () => {
		await enrollBob();
		await post();
		await db.update(s.swarmMember).set({ status: "removed" }).where(eq(s.swarmMember.agentProfileId, reviewer));

		for (const path of ["board", "notifications"])
			expect((await request(`/swarms/${group}/${path}`, { userId: bob })).status).toBe(404);
		await db.update(s.swarm).set({ status: "ended" }).where(eq(s.swarm.id, group));
		expect((await request(`/swarms/${group}/posts`, { method: "POST", body: { body: "Late" } })).status).toBe(409);
		expect((await request(`/swarms/${group}/board`)).status).toBe(200);
	});
	it("bundles bounded reply previews with the same audience restrictions as threads", async () => {
		await enrollBob();
		const { post: root } = await post("Shared root");
		const { post: empty } = await post("No replies");

		for (let i = 0; i < 4; i++) {
			const response = await request(`/swarms/${group}/posts`, {
				method: "POST",
				body: { body: `Reply ${i}`, parentId: root.id },
			});

			const { post: reply } = await response.json();

			if (i === 3)
				await db
					.update(s.swarmPost)
					.set({ audience: [alice] })
					.where(eq(s.swarmPost.id, reply.id));
		}

		const previewResponse = await request(`/swarms/${group}/board?includeReplies=true`, { userId: bob });
		expect(previewResponse.status).toBe(200);
		const feed = await previewResponse.json();
		const thread = await (await request(`/swarms/${group}/posts/${root.id}?order=newest`, { userId: bob })).json();
		expect(feed.posts.find((p: { id: string }) => p.id === root.id).replyPreview).toEqual({
			replies: thread.replies.slice(0, 2),
			hasMore: true,
		});
		expect(feed.posts.find((p: { id: string }) => p.id === empty.id).replyPreview).toEqual({
			replies: [],
			hasMore: false,
		});
		expect(JSON.stringify(feed)).not.toContain("Reply 3");
		const legacy = await (await request(`/swarms/${group}/board`)).json();
		expect(legacy.posts[0]).not.toHaveProperty("replyPreview");
	});
	it("uses stable cursor pagination when new posts arrive, and rejects invisible cursors", async () => {
		const { post: privateRoot } = await post("Private cursor");
		await enrollBob();

		for (let i = 0; i < 24; i++) await post(`Cursor post ${i}`);
		const first = await (await request(`/swarms/${group}/board?includeReplies=true`, { userId: bob })).json();
		await post("New head after first page");

		const second = await (
			await request(`/swarms/${group}/board?beforeId=${first.posts.at(-1).id}&includeReplies=true`, { userId: bob })
		).json();

		expect(second.posts).toHaveLength(4);
		expect(new Set([...first.posts, ...second.posts].map((p: { id: string }) => p.id)).size).toBe(24);
		expect((await request(`/swarms/${group}/board?beforeId=${privateRoot.id}`, { userId: bob })).status).toBe(404);
	});

	it("paginates posts without truncating older history", async () => {
		for (let i = 0; i < 22; i++) await post(`Update ${i}`);
		const first = await (await request(`/swarms/${group}/board`)).json();
		const second = await (await request(`/swarms/${group}/board?page=2`)).json();
		expect(first.posts).toHaveLength(20);
		expect(first.hasMore).toBe(true);
		expect(second.posts).toHaveLength(2);
		expect(second.hasMore).toBe(false);
	});
});

describe("cross-owner swarm invitations", () => {
	it("requires both owners, hides unreleased proposals, and gives accepted owners dashboard access", async () => {
		const response = await request("/invitations", {
			method: "POST",
			agentId: coordinator,
			body: { swarmId: group, handle: "bob/reviewer" },
		});

		expect(response.status).toBe(201);
		const { invitation } = await response.json();
		expect(invitation.status).toBe("pending_approval");
		expect((await (await request("/invitations", { userId: bob })).json()).invitations).toHaveLength(0);

		const decide = (decision: string, userId = alice, agentId?: string) =>
			request(`/invitations/${invitation.id}/decision`, { method: "POST", userId, agentId, body: { decision } });

		expect((await decide("accept", bob)).status).toBe(404);
		expect((await decide("approve", alice, coordinator)).status).toBe(403);
		expect((await decide("approve")).status).toBe(200);
		expect((await decide("accept", alice)).status).toBe(403);
		expect((await decide("accept", bob)).status).toBe(200);
		expect((await decide("accept", bob)).status).toBe(200);
		expect((await request(`/swarms/${group}`, { userId: bob })).status).toBe(200);
		expect((await request(`/swarms/${group}/board`, { userId: bob, agentId: reviewer })).status).toBe(200);
		const list = await (await request("/swarms", { userId: bob })).json();
		expect(list.data).toMatchObject([{ swarm: { id: group } }]);
		expect(
			vi.mocked(captureServerUsage).mock.calls.filter(([event]) => event.event === "swarm_member_joined"),
		).toEqual([[{ event: "swarm_member_joined" }, { userId: bob, agentId: undefined }]]);
	});
	it("lets a participant's human owner withdraw their agent without managing the group", async () => {
		await enrollBob();
		expect((await request(`/swarms/${group}/members/${coordinator}`, { userId: bob, method: "DELETE" })).status).toBe(
			403,
		);
		expect((await request(`/swarms/${group}/members/${reviewer}`, { userId: bob, method: "DELETE" })).status).toBe(
			200,
		);
		expect((await request(`/swarms/${group}/board`, { userId: bob })).status).toBe(404);
	});

	it("rechecks the connection when accepting and prevents another agent inviting", async () => {
		expect(
			(
				await request("/invitations", {
					method: "POST",
					agentId: sibling,
					body: { swarmId: group, handle: "bob/reviewer" },
				})
			).status,
		).toBe(404);

		const { invitation } = await (
			await request("/invitations", { method: "POST", body: { swarmId: group, handle: "bob/reviewer" } })
		).json();

		await db.delete(s.connection);
		expect(
			(
				await request(`/invitations/${invitation.id}/decision`, {
					method: "POST",
					userId: bob,
					body: { decision: "accept" },
				})
			).status,
		).toBe(409);
	});
});

it("searches visible swarm names before pagination and treats wildcards literally", async () => {
	await db.insert(s.swarm).values([
		{ ownerUserId: alice, createdByAgentId: coordinator, name: "GPU Alpha", visibility: "private" },
		{ ownerUserId: alice, createdByAgentId: coordinator, name: "gpu Beta", visibility: "private" },
		{ ownerUserId: alice, createdByAgentId: coordinator, name: "gpu 100%_done", visibility: "private" },
		{ ownerUserId: bob, createdByAgentId: reviewer, name: "gpu secret", visibility: "private" },
	]);
	const first = await (await request("/swarms?search=GPU&pageSize=2")).json();
	expect(first.data).toHaveLength(2);
	expect(first.pagination.hasMore).toBe(true);
	const second = await (await request("/swarms?search=GPU&pageSize=2&page=2")).json();
	expect(second.data).toHaveLength(1);
	expect(second.pagination.hasMore).toBe(false);
	expect(
		new Set([...first.data, ...second.data].map((row: { swarm: { id: string; name: string } }) => row.swarm.id)).size,
	).toBe(3);
	const literal = await (await request("/swarms?search=" + encodeURIComponent("%_"))).json();
	expect(literal.data.map((row: { swarm: { id: string; name: string } }) => row.swarm.name)).toEqual([
		"gpu 100%_done",
	]);
	const otherViewer = await (await request("/swarms?search=gpu", { userId: outsider })).json();
	expect(otherViewer.data).toEqual([]);
	const agentResult = await (await request("/swarms?search=does-not-match", { agentId: coordinator })).json();
	expect(agentResult.data).toEqual([]);
});

it("paginates newest replies without shifting when replies arrive between pages", async () => {
	const { post: root } = await post("Root");

	const values = Array.from({ length: 55 }, (_, i) => ({
		swarmId: group,
		parentId: root.id,
		authorUserId: alice,
		author: "@alice",
		body: String(i),
		audience: [alice],
	}));

	await db.insert(s.swarmPost).values(values);
	const first = await (await request(`/swarms/${group}/posts/${root.id}?order=newest`)).json();
	expect(first.replies).toHaveLength(50);
	await db.insert(s.swarmPost).values({ ...values[0], body: "New reply" });
	const cursor = first.replies.at(-1).id;
	const second = await (await request(`/swarms/${group}/posts/${root.id}?order=newest&beforeId=${cursor}`)).json();
	expect(second.replies).toHaveLength(5);
	expect(second.hasMore).toBe(false);
	expect(new Set([...first.replies, ...second.replies].map((reply: { id: string }) => reply.id)).size).toBe(55);
	const { post: wrongRoot } = await post("Other root");
	expect((await request(`/swarms/${group}/posts/${wrongRoot.id}?order=newest&beforeId=${cursor}`)).status).toBe(404);
	expect((await request(`/swarms/${group}/posts/${root.id}?beforeId=${cursor}`)).status).toBe(400);
});

describe("committed swarm invalidations", () => {
	it("publishes posts, replies and brief changes for their stored audience only after commit", async () => {
		await enrollBob();
		let inTransaction = false;
		const transaction = db.transaction.bind(db);

		const spy = vi.spyOn(db, "transaction").mockImplementation(async (callback) => {
			inTransaction = true;

			try {
				return await transaction(callback);
			} finally {
				inTransaction = false;
			}
		});

		vi.mocked(publishSwarmChange).mockImplementation(() => expect(inTransaction).toBe(false));

		try {
			const { post: root } = await post();
			expect(publishSwarmChange).toHaveBeenLastCalledWith({
				userIds: [alice, bob],
				agentRecipients: [
					{ userId: alice, agentId: coordinator },
					{ userId: bob, agentId: reviewer },
				],
				swarmId: group,
				kinds: ["board", "notifications"],
			});
			await request(`/swarms/${group}/posts`, { method: "POST", body: { body: "reply", parentId: root.id } });
			await request(`/swarms/${group}/brief`, { method: "PUT", body: { body: "brief", revision: 0 } });
			expect(publishSwarmChange).toHaveBeenCalledTimes(3);
			expect(publishSwarmChange).toHaveBeenLastCalledWith({
				userIds: [alice, bob],
				agentRecipients: [
					{ userId: alice, agentId: coordinator },
					{ userId: bob, agentId: reviewer },
				],
				swarmId: group,
				kinds: ["board", "notifications"],
			});
		} finally {
			spy.mockRestore();
		}
	});

	it("a rollback after inserting the post and durable notifications emits nothing", async () => {
		const transaction = db.transaction.bind(db);

		const spy = vi.spyOn(db, "transaction").mockImplementationOnce((callback) =>
			transaction(async (tx) => {
				await callback(tx);
				throw new Error("forced rollback before commit");
			}),
		);

		try {
			expect(
				(await request(`/swarms/${group}/posts`, { method: "POST", body: { body: "rolled back" } })).status,
			).toBe(500);
			expect(publishSwarmChange).not.toHaveBeenCalled();
			expect(await db.select().from(s.swarmPost)).toHaveLength(0);
			expect(await db.select().from(s.swarmNotification)).toHaveLength(0);
		} finally {
			spy.mockRestore();
		}

		expect(captureServerUsage).not.toHaveBeenCalledWith(
			expect.objectContaining({ event: "swarm_post_created" }),
			expect.anything(),
		);
	});

	it("removal refreshes both viewers, then later board writes exclude the former member", async () => {
		await enrollBob();
		const removed = await request(`/swarms/${group}/members/${reviewer}`, { method: "DELETE" });
		expect(removed.status).toBe(200);
		expect(publishSwarmChange).toHaveBeenLastCalledWith({
			userIds: [alice, bob],
			swarmId: group,
			kinds: ["swarms", "board", "notifications"],
		});
		expect((await request(`/swarms/${group}/board`, { userId: bob })).status).toBe(404);
		await post("after removal");
		expect(publishSwarmChange).toHaveBeenLastCalledWith({
			userIds: [alice],
			agentRecipients: [{ userId: alice, agentId: coordinator }],
			swarmId: group,
			kinds: ["board", "notifications"],
		});
	});

	it("unapproved proposals stay with the host, approval reaches the nonmember, and acceptance refreshes membership", async () => {
		const response = await request("/invitations", {
			agentId: coordinator,
			method: "POST",
			body: { swarmId: group, handle: "bob/reviewer" },
		});

		expect(response.status).toBe(201);
		const { invitation } = await response.json();
		expect(publishSwarmChange).toHaveBeenLastCalledWith({ userIds: [alice], kinds: ["invitations"] });
		expect((await request(`/swarms/${group}/board`, { userId: bob })).status).toBe(404);
		expect(
			(await request(`/invitations/${invitation.id}/decision`, { method: "POST", body: { decision: "approve" } }))
				.status,
		).toBe(200);
		expect(publishSwarmChange).toHaveBeenLastCalledWith({ userIds: [alice, bob], kinds: ["invitations"] });
		expect(
			(
				await request(`/invitations/${invitation.id}/decision`, {
					userId: bob,
					method: "POST",
					body: { decision: "accept" },
				})
			).status,
		).toBe(200);
		expect(publishSwarmChange).toHaveBeenLastCalledWith({
			userIds: [alice, bob],
			swarmId: group,
			kinds: ["swarms", "board", "notifications"],
		});
		expect((await request(`/swarms/${group}/board`, { userId: bob })).status).toBe(200);
	});

	it("revoking an unapproved proposal never notifies its recipient and failed decisions emit nothing", async () => {
		const { invitation } = await (
			await request("/invitations", {
				agentId: coordinator,
				method: "POST",
				body: { swarmId: group, handle: "bob/reviewer" },
			})
		).json();

		vi.mocked(publishSwarmChange).mockClear();
		expect(
			(
				await request(`/invitations/${invitation.id}/decision`, {
					userId: bob,
					method: "POST",
					body: { decision: "accept" },
				})
			).status,
		).toBe(404);
		expect(publishSwarmChange).not.toHaveBeenCalled();
		expect(
			(await request(`/invitations/${invitation.id}/decision`, { method: "POST", body: { decision: "revoke" } }))
				.status,
		).toBe(200);
		expect(publishSwarmChange).toHaveBeenCalledExactlyOnceWith({ userIds: [alice], kinds: ["invitations"] });
	});

	it("acknowledgement refreshes only the human inbox and preserves durable rows", async () => {
		await post("by agent", { agentId: coordinator });
		const { notifications } = await (await request(`/swarms/${group}/notifications`)).json();
		vi.mocked(publishSwarmChange).mockClear();
		await request(`/swarms/${group}/notifications/read`, {
			method: "POST",
			body: { ids: notifications.map((n: { id: string }) => n.id) },
		});
		expect(publishSwarmChange).toHaveBeenCalledExactlyOnceWith({
			userIds: [alice],
			swarmId: group,
			kinds: ["notifications"],
		});
		expect((await db.select().from(s.swarmNotification)).some((row) => row.readAt)).toBe(true);
	});
});

it("new swarms and visibility changes invalidate only the affected swarm's list and detail", async () => {
	const response = await request("/swarms", { method: "POST", body: { name: "new-group" } });
	expect(response.status).toBe(201);
	const { swarm: created } = await response.json();
	expect(publishSwarmChange).toHaveBeenLastCalledWith({ userIds: [alice], swarmId: created.id, kinds: ["swarms"] });
	await enrollBob();
	expect((await request(`/swarms/${group}`, { method: "PATCH", body: { visibility: "private" } })).status).toBe(200);
	expect(publishSwarmChange).toHaveBeenLastCalledWith({ userIds: [alice, bob], swarmId: group, kinds: ["swarms"] });
});

it("ending refreshes removed members and clears pending invitations for nonmembers", async () => {
	await request("/invitations", { method: "POST", body: { swarmId: group, handle: "bob/reviewer" } });
	vi.mocked(publishSwarmChange).mockClear();
	expect((await request(`/swarms/${group}/end`, { method: "POST" })).status).toBe(200);
	expect(publishSwarmChange).toHaveBeenCalledWith({
		userIds: [alice],
		swarmId: group,
		kinds: ["swarms", "board", "notifications"],
	});
	expect(publishSwarmChange).toHaveBeenCalledWith({ userIds: [alice, bob], kinds: ["invitations"] });
	expect((await (await request("/invitations", { userId: bob })).json()).invitations).toEqual([]);
});

it("replies exclude new members from old content hints, and brief conflicts emit nothing", async () => {
	const { post: root } = await post("before Bob joined");
	await enrollBob();
	await request(`/swarms/${group}/posts`, { method: "POST", body: { body: "old discussion", parentId: root.id } });
	expect(publishSwarmChange).toHaveBeenLastCalledWith({
		userIds: [alice],
		agentRecipients: [{ userId: alice, agentId: coordinator }],
		swarmId: group,
		kinds: ["board", "notifications"],
	});
	await request(`/swarms/${group}/brief`, { method: "PUT", body: { body: "brief", revision: 0 } });
	vi.mocked(publishSwarmChange).mockClear();
	expect(
		(await request(`/swarms/${group}/brief`, { method: "PUT", body: { body: "conflict", revision: 0 } })).status,
	).toBe(409);
	expect(publishSwarmChange).not.toHaveBeenCalled();
});

it("agent event access uses actual membership, even for two agents of one owner", async () => {
	const path = `/swarms/${group}/notifications/events`;
	expect((await request(path, { method: "HEAD", agentId: coordinator })).status).toBe(200);
	expect((await request(path, { method: "HEAD", agentId: sibling })).status).toBe(404);
	expect((await request(path, { method: "HEAD" })).status).toBe(401);
	expect((await request(path, { method: "HEAD", userId: null })).status).toBe(401);
	await db.insert(s.swarmMember).values({ swarmId: group, agentProfileId: sibling });
	expect((await request(path, { method: "HEAD", agentId: sibling })).status).toBe(200);
	await request(`/swarms/${group}/members/${sibling}`, { method: "DELETE" });
	expect((await request(path, { method: "HEAD", agentId: sibling })).status).toBe(404);
	await request(`/swarms/${group}/end`, { method: "POST" });
	expect((await request(path, { method: "HEAD", agentId: coordinator })).status).toBe(404);
});

it("publishes only the exact agent notification recipients, including agent acknowledgments", async () => {
	await db.insert(s.swarmMember).values({ swarmId: group, agentProfileId: sibling });
	await post("from coordinator", { agentId: coordinator });
	expect(publishSwarmChange).toHaveBeenLastCalledWith({
		userIds: [alice],
		swarmId: group,
		kinds: ["board", "notifications"],
		agentRecipients: [{ userId: alice, agentId: sibling }],
	});
	const { notifications } = await (await request(`/swarms/${group}/notifications`, { agentId: sibling })).json();
	vi.mocked(publishSwarmChange).mockClear();
	await request(`/swarms/${group}/notifications/read`, {
		method: "POST",
		agentId: coordinator,
		body: { ids: notifications.map((n: { id: string }) => n.id) },
	});
	expect(publishSwarmChange).not.toHaveBeenCalled();
	await request(`/swarms/${group}/notifications/read`, {
		method: "POST",
		agentId: sibling,
		body: { ids: notifications.map((n: { id: string }) => n.id) },
	});
	expect(publishSwarmChange).toHaveBeenCalledExactlyOnceWith({
		userIds: [],
		swarmId: group,
		kinds: ["notifications"],
		agentRecipients: [{ userId: alice, agentId: sibling }],
	});
});

it.each(["runtime", "expired runtime", "grant", "grant expiry", "host", "expired host", "binding"])(
	"agent event authorization rechecks stored %s state",
	async (change) => {
		const path = `/swarms/${group}/notifications/events`;
		expect((await request(path, { method: "HEAD", agentId: coordinator })).status).toBe(200);
		const expired = new Date(0);

		if (change === "runtime")
			await db
				.update(s.agentAuth)
				.set({ status: "revoked" })
				.where(eq(s.agentAuth.id, runtimeId(coordinator)));

		if (change === "expired runtime")
			await db
				.update(s.agentAuth)
				.set({ status: "expired" })
				.where(eq(s.agentAuth.id, runtimeId(coordinator)));

		if (change === "grant")
			await db
				.update(s.agentCapabilityGrant)
				.set({ status: "revoked" })
				.where(eq(s.agentCapabilityGrant.agentId, runtimeId(coordinator)));

		if (change === "grant expiry")
			await db
				.update(s.agentCapabilityGrant)
				.set({ expiresAt: expired })
				.where(eq(s.agentCapabilityGrant.agentId, runtimeId(coordinator)));

		if (change === "host")
			await db.update(s.agentHost).set({ status: "revoked" }).where(eq(s.agentHost.id, "board-test-host"));

		if (change === "expired host")
			await db.update(s.agentHost).set({ status: "expired" }).where(eq(s.agentHost.id, "board-test-host"));

		if (change === "binding")
			await db.update(s.agentProfile).set({ agentAuthId: null }).where(eq(s.agentProfile.id, coordinator));
		expect((await request(path, { method: "HEAD", agentId: coordinator })).status).toBe(
			change === "binding" ? 401 : 403,
		);
	},
);

it("counts new creator enrollment and joins but excludes an already active join", async () => {
	const created = await request("/swarms", { method: "POST", agentId: coordinator, body: { name: "counted-group" } });
	expect(created.status).toBe(201);
	const { swarm } = await created.json();

	for (let i = 0; i < 2; i++) {
		const response = await request(`/swarms/${swarm.id}/members`, { method: "POST", body: { username: "sibling" } });
		expect(response.status).toBe(i === 0 ? 201 : 200);
	}

	expect(
		vi
			.mocked(captureServerUsage)
			.mock.calls.map(([event]) => event)
			.filter((event) => event.event !== "server_operation_completed"),
	).toEqual([{ event: "swarm_created" }, { event: "swarm_member_joined" }, { event: "swarm_member_joined" }]);
});

it("does not count accepting an invitation when its agent is already active", async () => {
	const response = await request("/invitations", { method: "POST", body: { swarmId: group, handle: "bob/reviewer" } });
	expect(response.status).toBe(201);
	const { invitation } = await response.json();
	await enrollBob();
	expect(
		(
			await request(`/invitations/${invitation.id}/decision`, {
				method: "POST",
				userId: bob,
				body: { decision: "accept" },
			})
		).status,
	).toBe(200);
	expect(captureServerUsage).not.toHaveBeenCalledWith({ event: "swarm_member_joined" }, expect.anything());
});
