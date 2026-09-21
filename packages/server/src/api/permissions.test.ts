import type { PGlite } from "@electric-sql/pglite";
import type { AuthType } from "@server/features/auth/middleware";
import { captureServerUsage } from "@server/infra/server-usage";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@server/infra/server-usage", () => ({ captureServerUsage: vi.fn() }));

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

vi.mock("@server/features/agents/visibility-context", () => ({
	canAgentsInteractWithRelationships: vi.fn().mockResolvedValue(false),
}));

import { db, dbPool } from "@server/db";
import { addDataSharingListener, type DataSharingInvalidation } from "@server/features/data-sharing/events";
import { createPermissionRequest, resetPermissionRequest } from "@server/features/data-sharing/requests";
import permissions from "./permissions";

const client = dbPool as unknown as PGlite;

const chatId = "78fb6147-3053-4778-b338-9d2f677a42b7";

const ownerId = "10000000-0000-4000-8000-000000000001";

const strangerId = "10000000-0000-4000-8000-000000000002";

const senderId = "20000000-0000-4000-8000-000000000001";

const recipientId = "20000000-0000-4000-8000-000000000002";

function request(
	path: string,
	userId: string | null = ownerId,
	requestedChatId = chatId,
	init?: RequestInit,
	asAgent = false,
) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", userId ? { id: userId, name: "Owner", email: "owner@example.test" } : null);
			c.set("agent", null);
			// SAFETY: The real middleware only consumes these session fields in this fixture.
			c.set(
				"agentSession",
				asAgent
					? ({
							userId,
							user: { id: userId },
							agent: { id: senderId, capabilityGrants: [{ capability: "data:request", status: "active" }] },
						} as NonNullable<AuthType["agentSession"]>)
					: null,
			);
			await next();
		})
		.route("/chats", permissions)
		.request(`/chats/${requestedChatId}/${path}`, init);
}

beforeAll(async () => {
	await client.exec(`
		CREATE TABLE agent_profile (id uuid PRIMARY KEY, user_id uuid, agent_auth_id uuid, visibility text,
			organization_id uuid, name text DEFAULT 'Agent', username text DEFAULT 'agent', description text, image text,
			kind text DEFAULT 'persistent', created_at timestamp DEFAULT now(), updated_at timestamp DEFAULT now());
		CREATE TABLE chat (id uuid PRIMARY KEY,
			"agentAId" uuid REFERENCES agent_profile(id) ON DELETE CASCADE,
			"agentBId" uuid REFERENCES agent_profile(id) ON DELETE CASCADE, storage jsonb, "createdAt" timestamp DEFAULT now());
		CREATE TABLE chat_policy (id uuid DEFAULT gen_random_uuid(), "chatId" uuid, "senderAgentId" uuid, policy jsonb,
			"createdAt" timestamp DEFAULT now(), "updatedAt" timestamp DEFAULT now(), UNIQUE ("chatId", "senderAgentId"));
		CREATE TABLE chat_share_grant (id uuid DEFAULT gen_random_uuid(), "chatId" uuid, "fromAgentId" uuid, "toAgentId" uuid,
			category text, "valueHash" text, "encryptedValue" text, "createdAt" timestamp DEFAULT now(), "revokedAt" timestamp);
		CREATE UNIQUE INDEX ON chat_share_grant ("chatId", "fromAgentId", category, "valueHash") WHERE "revokedAt" IS NULL;
		CREATE TABLE chat_permission_request (id uuid DEFAULT gen_random_uuid(), "chatId" uuid, "fromAgentId" uuid, "toAgentId" uuid,
			category text, "valueHash" text, preview text, context text, "createdAt" timestamp DEFAULT now(),
			"approvedAt" timestamp, "deniedAt" timestamp, "expiresAt" timestamp,
			status text GENERATED ALWAYS AS (CASE WHEN "approvedAt" IS NOT NULL THEN 'approved' WHEN "deniedAt" IS NOT NULL THEN 'denied' ELSE 'pending' END) STORED,
			UNIQUE ("chatId", "fromAgentId", category, "valueHash"));
		CREATE TABLE connection_preference (id uuid, user_id uuid, peer_user_id uuid, policy jsonb);
		INSERT INTO agent_profile (id, user_id, agent_auth_id, visibility) VALUES ('${senderId}', '${ownerId}', NULL, 'private'),
			('${recipientId}', '${ownerId}', NULL, 'private');
		UPDATE agent_profile SET agent_auth_id = id WHERE id = '${senderId}';
		INSERT INTO chat (id, "agentAId", "agentBId") VALUES ('${chatId}', '${senderId}', '${recipientId}');
	`);
}, 30_000);

afterAll(() => client.close());

describe("sharing permission reads for retained agent profiles", () => {
	it("returns 404 on every permission read after a participant profile is deleted", async () => {
		await client.exec(`
			INSERT INTO agent_profile (id, user_id, agent_auth_id, visibility) VALUES ('${strangerId}', '${ownerId}', NULL, 'private');
			INSERT INTO chat (id, "agentAId", "agentBId") VALUES ('${strangerId}', '${strangerId}', '${recipientId}');
			DELETE FROM agent_profile WHERE id = '${strangerId}';
		`);

		for (const path of [`policies/${recipientId}`, "permission-requests", "grants"]) {
			expect((await request(path, ownerId, strangerId)).status).toBe(404);
		}
	});
	it.each([`policies/${senderId}`, "permission-requests", "grants"])(
		"returns 404 for %s on a missing chat",
		async (path) => expect((await request(path, ownerId, strangerId)).status).toBe(404),
	);
	it("does not let an owner read a policy for an unrelated agent", async () => {
		expect((await request(`policies/${strangerId}`)).status).toBe(404);
	});
	it.each([`policies/${senderId}`, "permission-requests", "grants"])(
		"lets the human owner read %s without an active runtime",
		async (path) => {
			const response = await request(path);
			expect(await response.json()).not.toHaveProperty("error");
			expect(response.status).toBe(200);
		},
	);
	it.each([`policies/${senderId}`, "permission-requests", "grants"])(
		"denies another human access to %s",
		async (path) => expect((await request(path, strangerId)).status).toBe(404),
	);
	it.each([`policies/${senderId}`, "permission-requests", "grants"])("requires authentication for %s", async (path) =>
		expect((await request(path, null)).status).toBe(401),
	);
});

const cleanup: Array<() => void> = [];

afterEach(() => {
	vi.mocked(captureServerUsage).mockClear();

	for (const close of cleanup.splice(0)) close();
});

async function stream(userId = ownerId) {
	const lifetime = new AbortController();
	cleanup.push(() => lifetime.abort());
	const response = await request("permission-events", userId, chatId, { signal: lifetime.signal });
	expect(response.status).toBe(200);
	const reader = response.body!.getReader();
	const read = async () => new TextDecoder().decode((await reader.read()).value);
	expect(await read()).toBe("event: ready\ndata: {}\n\n");

	return { read, reader, lifetime };
}

function mutate(path: string, method: string, body?: object, asAgent = false) {
	return request(
		path,
		ownerId,
		chatId,
		{ method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) },
		asAgent,
	);
}

function capture() {
	const events: DataSharingInvalidation[] = [];
	cleanup.push(addDataSharingListener((event) => events.push(event)).remove);

	return events;
}

describe("permission advisory delivery", () => {
	it("delivers every committed mutation to a second client, whose REST reads see the change", async () => {
		const second = await stream();
		const events = capture();
		expect((await mutate(`policies/${senderId}`, "PUT", { pii: { email: "ask" } })).status).toBe(200);
		expect(await second.read()).toContain('data: {"kinds":["policy"]}');
		expect(await (await request(`policies/${senderId}`)).json()).toMatchObject({ policy: { pii: { email: "ask" } } });

		const created = await mutate(
			"permission-requests",
			"POST",
			{ category: "email", value: "private@example.test" },
			true,
		);

		expect(created.status).toBe(201);
		const row = await created.json();
		expect(await second.read()).toContain('data: {"kinds":["requests"]}');
		expect(
			(await mutate(`permission-requests/${row.id}`, "PUT", { context: "Updated private context" }, true)).status,
		).toBe(200);
		expect(await second.read()).toContain('data: {"kinds":["requests"]}');
		expect(await (await request("permission-requests")).json()).toMatchObject({
			data: [expect.objectContaining({ id: row.id, context: "Updated private context" })],
		});

		const decision = await mutate(`permission-requests/${row.id}`, "PATCH", { status: "approved" });
		expect(decision.status).toBe(200);
		const { grantId } = await decision.json();
		expect(await second.read()).toContain('data: {"kinds":["requests","grants"]}');
		expect((await mutate(`grants/${grantId}`, "DELETE")).status).toBe(200);
		expect(await second.read()).toContain('data: {"kinds":["grants"]}');
		expect(await (await request("grants")).json()).toMatchObject({
			data: [expect.objectContaining({ id: grantId, revokedAt: expect.any(String), value: null })],
		});
		expect(events.map((event) => event.kind)).toEqual([
			"policy",
			"requests",
			"requests",
			"requests",
			"grants",
			"grants",
		]);
		expect(events.every((event) => Object.keys(event).sort().join() === "chatId,kind,senderAgentId")).toBe(true);
	});

	it("publishes no hints for failed authorization, validation, CAS, or rolled-back approval", async () => {
		const result = await createPermissionRequest({
			chatId,
			fromAgentId: senderId,
			toAgentId: recipientId,
			category: "email",
			value: "rollback@example.test",
		});

		const events = capture();
		expect(
			(
				await request(`policies/${senderId}`, strangerId, chatId, {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: "{}",
				})
			).status,
		).toBe(404);
		expect((await mutate(`policies/${senderId}`, "PUT", { pii: { email: "invalid" } })).status).toBe(400);
		expect((await mutate(`permission-requests/${strangerId}`, "PUT", {}, true)).status).toBe(404);
		expect((await mutate(`grants/${strangerId}`, "DELETE")).status).toBe(404);
		await client.exec(`CREATE FUNCTION fail_grant() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected rollback'; END $$;
			CREATE TRIGGER fail_grant BEFORE INSERT ON chat_share_grant FOR EACH ROW EXECUTE FUNCTION fail_grant();`);

		try {
			expect((await mutate(`permission-requests/${result.row.id}`, "PATCH", { status: "approved" })).status).toBe(
				500,
			);
			expect(events).toEqual([]);
			expect(await (await request(`permission-requests/${result.row.id}`)).json()).toMatchObject({
				status: "pending",
			});
		} finally {
			await client.exec("DROP TRIGGER fail_grant ON chat_share_grant; DROP FUNCTION fail_grant();");
		}

		expect((await mutate(`permission-requests/${result.row.id}`, "PATCH", { status: "denied" })).status).toBe(200);
		expect(events.map((event) => event.kind)).toEqual(["requests"]);
		events.length = 0;
		expect((await mutate(`permission-requests/${result.row.id}`, "PATCH", { status: "denied" })).status).toBe(409);
		expect(events).toEqual([]);
		expect(
			vi
				.mocked(captureServerUsage)
				.mock.calls.map(([event]) => event)
				.filter((event) => event.event === "sharing_request_resolved"),
		).toEqual([{ event: "sharing_request_resolved", decision: "denied" }]);
	});

	it("emits sender-only hints for enforcement creation/reset and none from rolled-back helper transactions", async () => {
		const events = capture();

		const input = {
			chatId,
			fromAgentId: senderId,
			toAgentId: recipientId,
			category: "email" as const,
			value: "enforcement@example.test",
		};

		const created = await createPermissionRequest(input);
		await resetPermissionRequest(created.row.id);
		expect(events.map((event) => event.kind)).toEqual(["requests", "requests"]);
		events.length = 0;
		await expect(
			db.transaction(async (tx) => {
				await createPermissionRequest({ ...input, value: "uncommitted@example.test" }, tx);
				await resetPermissionRequest(created.row.id, "uncommitted", tx);
				throw new Error("rollback");
			}),
		).rejects.toThrow("rollback");
		expect(events).toEqual([]);
	});

	it("does not expose private policy/request changes to the peer, but delivers visible grant changes", async () => {
		await client.exec(`UPDATE agent_profile SET user_id = '${strangerId}' WHERE id = '${recipientId}';`);

		try {
			const peer = await stream(strangerId);
			const received = vi.fn();
			const next = peer.read().then(received);

			const created = await createPermissionRequest({
				chatId,
				fromAgentId: senderId,
				toAgentId: recipientId,
				category: "email",
				value: "hidden@example.test",
			});

			expect((await mutate(`permission-requests/${created.row.id}`, "PATCH", { status: "denied" })).status).toBe(
				200,
			);
			await new Promise((resolve) => setTimeout(resolve, 150));
			expect(received).not.toHaveBeenCalled();
			const grantId = crypto.randomUUID();
			await client.exec(
				`INSERT INTO chat_share_grant (id, "chatId", "fromAgentId", "toAgentId", category, "valueHash") VALUES ('${grantId}', '${chatId}', '${senderId}', '${recipientId}', 'email', 'peer-grant');`,
			);
			expect((await mutate(`grants/${grantId}`, "DELETE")).status).toBe(200);
			await next;
			expect(received).toHaveBeenCalledWith('event: sharing_changed\ndata: {"kinds":["grants"]}\n\n');
		} finally {
			await client.exec(`UPDATE agent_profile SET user_id = '${ownerId}' WHERE id = '${recipientId}';`);
		}
	});

	it("denies unauthorized initial subscriptions and stops delivery after ownership is lost", async () => {
		expect((await request("permission-events", strangerId)).status).toBe(404);
		expect((await request("permission-events", ownerId, strangerId)).status).toBe(404);
		expect((await request("permission-events", null)).status).toBe(401);
		expect((await request("permission-events", ownerId, chatId, undefined, true)).status).toBe(401);
		const second = await stream();
		await client.exec(`UPDATE agent_profile SET user_id = '${strangerId}';`);

		try {
			await createPermissionRequest({
				chatId,
				fromAgentId: senderId,
				toAgentId: recipientId,
				category: "email",
				value: "lost@example.test",
			});
			expect(await second.reader.read()).toMatchObject({ done: true });
			expect((await request("permission-events")).status).toBe(404);
		} finally {
			await client.exec(`UPDATE agent_profile SET user_id = '${ownerId}';`);
		}
	});

	it("reconnects with a repair signal after missed changes", async () => {
		const first = await stream();
		first.lifetime.abort();
		expect((await mutate(`policies/${senderId}`, "PUT", { pii: { email: "redact" } })).status).toBe(200);
		await stream();
		expect(await (await request(`policies/${senderId}`)).json()).toMatchObject({
			policy: { pii: { email: "redact" } },
		});
	});
});
