import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import type { AuthType } from "@server/features/auth/middleware";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();
	return { db: drizzle({ client, relations }), dbPool: client };
});
vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));
vi.mock("@server/features/auth/auth", () => ({ auth: {} }));
vi.mock("@server/features/presence/presence", () => ({
	queryPresenceSnapshots: async () => ({ available: false, snapshots: [] }),
}));

vi.mock("@server/infra/s2", () => ({ createS2Basin: () => basin }));
vi.mock("@server/features/streams/backend", async (original) => {
	const actual = await original<typeof import("@server/features/streams/backend")>();
	const { MemoryStream } = await import("@server/features/streams/testing");
	const logs = new Map<string, InstanceType<typeof MemoryStream>>();
	return {
		...actual,
		s2Backend: (_basin: unknown, source: { generation: string }) => {
			let log = logs.get(source.generation);
			if (!log) {
				log = new MemoryStream();
				logs.set(source.generation, log);
			}
			return log;
		},
	};
});
const basin = { streams: { create: async () => {}, reconfigure: async () => {} } };
process.env.YELLO_E2E_LOCAL_S2 = "1";
process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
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

function request(
	path: string,
	input: { userId?: string | null; agentId?: string; capability?: string; method?: string; body?: unknown } = {},
) {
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
				: {
						headers: { "content-type": "application/json" },
						body: JSON.stringify(
							path.endsWith("/posts") || path.endsWith("/brief")
								? { clientOperationId: crypto.randomUUID(), ...(input.body as object) }
								: input.body,
						),
					}),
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
	await db.insert(s.agentHost).values({ id: "board-test-host", createdAt: now, updatedAt: now }).onConflictDoNothing();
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
	await db.insert(s.conversationSource).values({ swarmId: group, mode: "postgres" });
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
	it("applies recipient policies and rolls back restricted posts and notifications", async () => {
		await enrollBob();
		const result = await post("Contact alice@example.com");
		expect(result.redacted).toBe(true);
		expect(result.post.body).not.toContain("alice@example.com");
		await db.insert(s.connectionPreference).values({
			userId: alice,
			peerUserId: bob,
			policy: { version: 1, rules: { communication: { pii: { modes: { email: "deny" } } } } },
		});
		expect(
			(await request(`/swarms/${group}/posts`, { method: "POST", body: { body: "alice@example.com" } })).status,
		).toBe(409);
		expect(await db.select().from(s.swarmPost)).toHaveLength(1);
		expect((await (await request(`/swarms/${group}/board`)).json()).posts).toHaveLength(1);
		expect(await db.select().from(s.swarmNotification)).toHaveLength(3);
		await db.delete(s.connection);
		expect(
			(await request(`/swarms/${group}/posts`, { method: "POST", body: { body: "An ordinary update" } })).status,
		).toBe(409);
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
			expect(response.status).toBe(201);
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
	for (const value of values)
		await request(`/swarms/${group}/posts`, { method: "POST", body: { body: value.body, parentId: root.id } });
	const first = await (await request(`/swarms/${group}/posts/${root.id}?order=newest`)).json();
	expect(first.replies).toHaveLength(50);
	await request(`/swarms/${group}/posts`, { method: "POST", body: { body: "New reply", parentId: root.id } });
	const cursor = first.replies.at(-1).id;
	const second = await (await request(`/swarms/${group}/posts/${root.id}?order=newest&beforeId=${cursor}`)).json();
	expect(second.replies).toHaveLength(5);
	expect(second.hasMore).toBe(false);
	expect(new Set([...first.replies, ...second.replies].map((reply: { id: string }) => reply.id)).size).toBe(55);
	const { post: wrongRoot } = await post("Other root");
	expect((await request(`/swarms/${group}/posts/${wrongRoot.id}?order=newest&beforeId=${cursor}`)).status).toBe(404);
	expect((await request(`/swarms/${group}/posts/${root.id}?beforeId=${cursor}`)).status).toBe(400);
});

describe("PostgreSQL board operation guarantees", () => {
	it("replays the same post receipt and rejects a changed request with that key", async () => {
		const body = { body: "An idempotent update", clientOperationId: "stable-post" };
		const first = await request(`/swarms/${group}/posts`, { method: "POST", body });
		const replay = await request(`/swarms/${group}/posts`, { method: "POST", body });
		expect(first.status).toBe(201);
		expect(await replay.json()).toEqual(await first.json());
		expect(
			(await request(`/swarms/${group}/posts`, { method: "POST", body: { ...body, body: "Different" } })).status,
		).toBe(409);
		expect((await (await request(`/swarms/${group}/board`)).json()).posts).toHaveLength(1);
		expect(await db.select().from(s.swarmPost)).toHaveLength(1);
		expect(await db.select().from(s.swarmNotification)).toHaveLength(1);
	});
	it("returns a committed post or brief retry after the swarm ends", async () => {
		const body = { body: "Committed before end", clientOperationId: "before-end" };
		const first = await request(`/swarms/${group}/posts`, { method: "POST", body });
		expect(first.status).toBe(201);
		const brief = { body: "Goal", revision: 0, clientOperationId: "brief-before-end" };
		const firstBrief = await request(`/swarms/${group}/brief`, { method: "PUT", body: brief });
		expect(firstBrief.status).toBe(200);
		await db.update(s.swarm).set({ status: "ended" }).where(eq(s.swarm.id, group));
		const retry = await request(`/swarms/${group}/posts`, { method: "POST", body });
		expect(retry.status).toBe(201);
		expect(await retry.json()).toEqual(await first.json());
		expect(await (await request(`/swarms/${group}/brief`, { method: "PUT", body: brief })).json()).toEqual(
			await firstBrief.json(),
		);
		expect(
			(await request(`/swarms/${group}/posts`, { method: "POST", body: { ...body, clientOperationId: "new" } }))
				.status,
		).toBe(409);
	});
	it("deduplicates a brief retry while still rejecting a competing stale revision", async () => {
		const body = { body: "Shared goal", revision: 0, clientOperationId: "stable-brief" };
		const first = await request(`/swarms/${group}/brief`, { method: "PUT", body });
		expect(first.status).toBe(200);
		const retry = await request(`/swarms/${group}/brief`, { method: "PUT", body });
		expect(await retry.json()).toEqual(await first.json());
		expect(
			(await request(`/swarms/${group}/brief`, { method: "PUT", body: { ...body, clientOperationId: "competing" } }))
				.status,
		).toBe(409);
		expect(await db.select().from(s.swarmBrief)).toHaveLength(1);
	});
});

it("keeps board content and notifications in PostgreSQL and chat receipts in S2", async () => {
	await client.exec(`
		CREATE TEMP TABLE content_write_audit (table_name text, operation text);
		CREATE FUNCTION audit_content_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
			INSERT INTO content_write_audit VALUES (TG_TABLE_NAME, TG_OP);
			RETURN NEW;
		END $$;
	`);
	const tables = ["chat_message_delivery", "swarm_post", "swarm_brief", "swarm_notification"];
	try {
		for (const table of tables)
			await client.exec(
				`CREATE TRIGGER audit_content_write AFTER INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION audit_content_write()`,
			);
		const chatId = crypto.randomUUID();
		await db.insert(s.chat).values({ id: chatId, agentAId: coordinator, agentBId: sibling });
		await db.insert(s.conversationSource).values({ chatId, mode: "s2" });
		const { sendChatMessage } = await import("@server/features/chat/message-sender");
		const input = {
			basin: basin as never,
			chatId,
			fromAgentId: coordinator,
			toAgentId: sibling,
			content: "The draft is ready for review",
			clientMessageId: "same-chat-key",
		};
		const first = await sendChatMessage(input);
		expect(await sendChatMessage(input)).toEqual(first);
		await post("The draft is ready for review");
		expect(
			(
				await request(`/swarms/${group}/brief`, {
					method: "PUT",
					body: { body: "Review the draft", revision: 0 },
				})
			).status,
		).toBe(200);
		expect((await client.query("SELECT table_name FROM content_write_audit ORDER BY table_name")).rows).toEqual([
			{ table_name: "swarm_brief" },
			{ table_name: "swarm_notification" },
			{ table_name: "swarm_notification" },
			{ table_name: "swarm_post" },
		]);
	} finally {
		for (const table of tables) await client.exec(`DROP TRIGGER IF EXISTS audit_content_write ON ${table}`);
		await client.exec("DROP FUNCTION audit_content_write(); DROP TABLE content_write_audit");
	}
});

it("accepts pre-upgrade posts and brief saves without a client operation key", async () => {
	const created = await request(`/swarms/${group}/posts`, {
		method: "POST",
		body: { body: "Legacy client", clientOperationId: undefined },
	});
	expect(created.status).toBe(201);
	const brief = await request(`/swarms/${group}/brief`, {
		method: "PUT",
		body: { body: "Legacy brief", revision: 0, clientOperationId: undefined },
	});
	expect(brief.status).toBe(200);
});

it("rolls back board content and notifications when the delivery event cannot commit", async () => {
	await client.exec(`CREATE FUNCTION fail_swarm_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'event failure'; END $$;
 CREATE TRIGGER fail_swarm_event BEFORE INSERT ON swarm_event FOR EACH ROW EXECUTE FUNCTION fail_swarm_event()`);
	try {
		const response = await request(`/swarms/${group}/posts`, { method: "POST", body: { body: "Must roll back" } });
		expect(response.status).toBe(500);
		expect(await db.select().from(s.swarmPost)).toHaveLength(0);
		expect(await db.select().from(s.swarmNotification)).toHaveLength(0);
		expect(await db.select().from(s.swarmEvent)).toHaveLength(0);
	} finally {
		await client.exec("DROP TRIGGER fail_swarm_event ON swarm_event; DROP FUNCTION fail_swarm_event()");
	}
	await post("Next committed post");
	expect((await db.select().from(s.swarmEvent))[0]?.seqNum).toBe(0n);
});

it("orders concurrent commits and deduplicates concurrent retries in PostgreSQL", async () => {
	const body = { body: "One post", clientOperationId: "parallel" };
	const responses = await Promise.all([
		request(`/swarms/${group}/posts`, { method: "POST", body }),
		request(`/swarms/${group}/posts`, { method: "POST", body }),
	]);
	expect(responses.map((r) => r.status)).toEqual([201, 201]);
	expect(await responses[0]?.json()).toEqual(await responses[1]?.json());
	await Promise.all([post("Second"), post("Third")]);
	const events = await db.select().from(s.swarmEvent).orderBy(s.swarmEvent.seqNum);
	expect(events.map((r) => r.seqNum)).toEqual([0n, 1n, 2n]);
	expect(await db.select().from(s.swarmPost)).toHaveLength(3);
});

it("retains exact brief revisions in the PostgreSQL delivery history", async () => {
	for (let revision = 0; revision < 2; revision++) {
		expect(
			(
				await request(`/swarms/${group}/brief`, {
					method: "PUT",
					body: { body: `Revision ${revision + 1}`, revision },
				})
			).status,
		).toBe(200);
	}
	const [source] = await db.select().from(s.conversationSource).where(eq(s.conversationSource.swarmId, group));
	if (!source) throw new Error("Missing source");
	const { swarmEventBackend } = await import("@server/features/swarms/event-backend");
	const { describeSource } = await import("@server/features/streams/source");
	const { verifyRecord } = await import("@server/features/streams/records");
	const backend = swarmEventBackend(describeSource(source));
	expect(await backend.tail()).toBe("2");
	const rows = await backend.read("0", 100);
	expect(rows.map((r) => JSON.parse(r.body).payload.brief.body)).toEqual(["Revision 1", "Revision 2"]);
	expect((await db.select().from(s.swarmBrief))[0]?.body).toBe("Revision 2");
	for (const row of rows) expect((await verifyRecord(describeSource(source), row)).type).toBe("swarm");
	const abort = new AbortController();
	const follow = backend.follow("1", abort.signal)[Symbol.asyncIterator]();
	expect((await follow.next()).value?.seqNum).toBe("1");
	const pending = follow.next();
	abort.abort();
	expect((await pending).done).toBe(true);
});

it("reads existing PostgreSQL boards without an S2 import", async () => {
	await db.delete(s.conversationSource).where(eq(s.conversationSource.swarmId, group));
	await db.insert(s.swarmPost).values({ swarmId: group, author: "Alice", body: "Existing post", audience: [alice] });
	expect((await (await request(`/swarms/${group}/board`)).json()).posts[0].body).toBe("Existing post");
	await post("New post");
	expect((await (await request(`/swarms/${group}/board`)).json()).posts).toHaveLength(2);
	expect((await db.select().from(s.conversationSource))[0]?.mode).toBe("postgres");
	expect(await db.select().from(s.swarmEvent)).toHaveLength(1);
});
