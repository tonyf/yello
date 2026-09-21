import { readdir, readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import type { AuthType } from "@server/features/auth/middleware";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const client = new PGlite();

	return { db: drizzle({ client }), dbPool: client };
});

vi.mock("@server/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import { processAnalyticsDeletions } from "@server/features/analytics-deletion";
import { ANALYTICS_CONSENT_TEXT, ANALYTICS_CONSENT_VERSION } from "@server/protocol/analytics";
import { analytics } from "./analytics";

const client = dbPool as unknown as PGlite;

const owner = "10000000-0000-4000-8000-000000000001";

const peer = "10000000-0000-4000-8000-000000000002";

const transport = vi.fn<typeof fetch>();

function app(userId: string | null = owner, agent = false) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", userId ? { id: userId, email: "owner@example.test", name: "Owner" } : null);
			c.set("agentSession", agent ? ({ userId, agent: { id: "runtime" } } as AuthType["agentSession"]) : null);
			c.set("agent", null);
			c.set("activeOrganizationId", null);
			await next();
		})
		.route("/analytics", analytics);
}

async function choose(choice: "granted" | "denied", revision: string | null = null, userId = owner) {
	return app(userId).request("/analytics/preference", {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ userId, choice, revision, version: ANALYTICS_CONSENT_VERSION }),
	});
}

function capture(
	revision: string,
	userId: string | null = owner,
	data: unknown = { event: "page_view", page: "chats" },
) {
	return app(userId).request("/analytics/capture", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ userId: userId ?? owner, revision, data }),
	});
}

beforeAll(async () => {
	const directory = new URL("../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
}, 30_000);

beforeEach(async () => {
	vi.stubEnv("POSTHOG_API_KEY", "phc_test");
	vi.stubEnv("POSTHOG_HOST", "https://us.i.posthog.com");
	vi.stubEnv("POSTHOG_API_HOST", "https://us.posthog.com");
	vi.stubEnv("POSTHOG_PROJECT_ID", "123");
	vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "test_private_key");
	vi.stubGlobal("fetch", transport);
	transport.mockReset().mockResolvedValue(
		Response.json(
			{
				persons_found: 1,
				persons_deleted: 0,
				persons_queued_for_deletion: 1,
				events_queued_for_deletion: true,
				recordings_queued_for_deletion: true,
				deletion_errors: [],
			},
			{ status: 202 },
		),
	);
	await db.delete(s.user);
	await db.delete(s.analyticsDeletion);
	await db
		.insert(s.user)
		.values([owner, peer].map((id) => ({ id, name: "Owner", email: `${id}@example.test`, createdAt: new Date() })));
});

afterAll(async () => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	await client.close();
});

it("defaults existing accounts to unknown without collecting or inventing consent", async () => {
	const response = await app().request(`/analytics/preference?userId=${owner}`);
	expect(response.headers.get("cache-control")).toBe("no-store");
	expect(await response.json()).toMatchObject({ choice: "unknown", revision: null, updatedAt: null, available: true });
	expect(await (await capture(crypto.randomUUID())).json()).toEqual({ captured: false });
	expect(transport).not.toHaveBeenCalled();
	expect(await db.select().from(s.analyticsConsentRecord)).toHaveLength(0);
});

it("requires a human session and cannot act on another account", async () => {
	for (const server of [app(null), app(owner, true)]) {
		expect((await server.request(`/analytics/preference?userId=${owner}`)).status).toBe(401);
		expect((await server.request("/analytics/preference", { method: "PUT" })).status).toBe(401);
	}

	const granted = await (await choose("granted")).json();
	expect(await (await capture(granted.revision, peer)).json()).toEqual({ captured: false });
	expect((await capture(granted.revision, null)).status).toBe(401);
	expect(transport).not.toHaveBeenCalled();
});

it("records the exact wording, version and time independently of contract assent", async () => {
	const response = await choose("granted");
	expect(response.status).toBe(200);
	const granted = await response.json();
	const [record] = await db.select().from(s.analyticsConsentRecord);
	expect(record).toMatchObject({
		userId: owner,
		revision: granted.revision,
		choice: "granted",
		version: ANALYTICS_CONSENT_VERSION,
		wording: ANALYTICS_CONSENT_TEXT,
	});
	expect(record.createdAt).toBeInstanceOf(Date);
	expect(await db.select().from(s.legalAcceptance)).toHaveLength(0);
	expect((await app(peer).request(`/analytics/preference?userId=${peer}`)).status).toBe(200);
});

it("forwards only approved fields using the authenticated user identity", async () => {
	const granted = await (await choose("granted")).json();
	expect(await (await capture(granted.revision)).json()).toEqual({ captured: true });
	const [url, options] = transport.mock.calls[0];
	expect(String(url)).toBe("https://us.i.posthog.com/batch/");
	const body = JSON.parse(String(options?.body));
	expect(body).toEqual({
		api_key: "phc_test",
		batch: [
			{
				distinct_id: owner,
				event: "$identify",
				timestamp: expect.any(String),
				properties: {
					$set: {
						email: `${owner}@example.test`,
						name: "Owner",
						username: null,
						owner_user_id: owner,
						actor_type: "human",
					},
					$geoip_disable: true,
				},
			},
			{
				distinct_id: owner,
				event: "$pageview",
				timestamp: expect.any(String),
				properties: { page: "chats", user_id: owner, actor_type: "human", $geoip_disable: true },
			},
		],
	});
	expect(body.batch[0].distinct_id).toBe(owner);
});

it.each([
	{ event: "page_view", page: "chats", message: "private content" },
	{ event: "page_view", page: "/chats?token=secret" },
	{ event: "$identify", page: "chats" },
])("rejects unapproved properties and event names: %j", async (data) => {
	const granted = await (await choose("granted")).json();
	expect((await capture(granted.revision, owner, data)).status).toBe(400);
	expect(transport).not.toHaveBeenCalled();
});

it("withdraws for all devices without deleting the shared user history", async () => {
	const granted = await (await choose("granted")).json();
	const denied = await (await choose("denied", granted.revision)).json();
	expect(denied.choice).toBe("denied");
	expect(await (await capture(granted.revision)).json()).toEqual({ captured: false });
	expect(transport).not.toHaveBeenCalled();
	expect(await db.select().from(s.analyticsDeletion)).toEqual([]);
	expect(await db.select().from(s.analyticsConsentRecord)).toHaveLength(2);
});

it("rejects stale choices so an older open device cannot undo a withdrawal", async () => {
	const granted = await (await choose("granted")).json();
	await choose("denied", granted.revision);
	expect((await choose("granted", granted.revision)).status).toBe(409);
	expect((await (await app().request(`/analytics/preference?userId=${owner}`)).json()).choice).toBe("denied");
});

it("rotates the consent revision on later opt-in while retaining the user identity", async () => {
	const granted = await (await choose("granted")).json();
	const denied = await (await choose("denied", granted.revision)).json();
	const regranted = await (await choose("granted", denied.revision)).json();
	expect(regranted.revision).not.toBe(granted.revision);
	expect(await (await capture(granted.revision)).json()).toEqual({ captured: false });
	expect(await (await capture(regranted.revision)).json()).toEqual({ captured: true });
	expect(await db.select().from(s.analyticsDeletion)).toEqual([]);
	expect(JSON.parse(String(transport.mock.calls[0][1]?.body)).batch[1].distinct_id).toBe(owner);
});

it("saves either choice while collection remains off until provider deletion is configured", async () => {
	vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "");
	expect((await (await app().request(`/analytics/preference?userId=${owner}`)).json()).available).toBe(false);
	const response = await choose("granted");
	expect(response.status).toBe(200);
	const saved = await response.json();
	expect(saved).toMatchObject({ choice: "granted", available: false });
	expect(await (await capture(saved.revision)).json()).toEqual({ captured: false });
	expect((await choose("denied", saved.revision)).status).toBe(200);
	expect(transport).not.toHaveBeenCalled();
});

it("survives account deletion and retries provider failures without discarding the job", async () => {
	await choose("granted");
	// Existing deployments may still have a legacy grant identity to erase.
	await db.update(s.analyticsPreference).set({ distinctId: crypto.randomUUID() });
	const [preference] = await db.select().from(s.analyticsPreference);
	await db.delete(s.user).where(eq(s.user.id, owner));
	expect(await db.select().from(s.analyticsPreference)).toHaveLength(0);
	expect(await db.select().from(s.analyticsConsentRecord)).toHaveLength(0);
	await db.update(s.analyticsDeletion).set({ nextAttemptAt: new Date(0) });
	transport.mockResolvedValue(Response.json({ error: "unavailable" }, { status: 503 }));
	expect(await processAnalyticsDeletions()).toBe(2);
	expect((await db.select().from(s.analyticsDeletion)).every((job) => job.attempts === 1)).toBe(true);
	await db.update(s.analyticsDeletion).set({ nextAttemptAt: new Date(0) });
	transport.mockImplementation(async () =>
		Response.json(
			{
				persons_found: 1,
				persons_deleted: 0,
				persons_queued_for_deletion: 1,
				events_queued_for_deletion: true,
				recordings_queued_for_deletion: true,
				deletion_errors: [],
			},
			{ status: 202 },
		),
	);
	expect(await processAnalyticsDeletions()).toBe(2);
	expect((await db.select().from(s.analyticsDeletion)).map((job) => job.status)).toEqual(["accepted", "accepted"]);
	expect(await processAnalyticsDeletions()).toBe(0);
	const bodies = transport.mock.calls.slice(-2).map(([, options]) => JSON.parse(String(options?.body)));
	expect(bodies).toContainEqual({
		distinct_ids: [preference.distinctId],
		delete_events: true,
		delete_recordings: true,
	});
});

it("does not treat an incomplete provider response as successful deletion", async () => {
	await db.insert(s.analyticsDeletion).values({ distinctId: owner });
	transport.mockImplementation(async () =>
		Response.json(
			{
				persons_found: 1,
				persons_deleted: 0,
				persons_queued_for_deletion: 1,
				events_queued_for_deletion: false,
				recordings_queued_for_deletion: true,
				deletion_errors: [],
			},
			{ status: 202 },
		),
	);
	await processAnalyticsDeletions();
	expect(await db.select().from(s.analyticsDeletion)).toHaveLength(1);
});

it("waits for an already-started send before committing a withdrawal", async () => {
	const granted = await (await choose("granted")).json();
	let finish!: (response: Response) => void;
	transport.mockImplementationOnce(
		() =>
			new Promise<Response>((resolve) => {
				finish = resolve;
			}),
	);
	const sending = capture(granted.revision);
	await vi.waitFor(() => expect(transport).toHaveBeenCalledOnce());
	let withdrawn = false;

	const withdrawing = choose("denied", granted.revision).then((response) => {
		withdrawn = true;

		return response;
	});

	await new Promise((resolve) => setTimeout(resolve, 10));
	expect(withdrawn).toBe(false);
	finish(Response.json({ status: 1 }));
	await sending;
	expect((await withdrawing).status).toBe(200);
	expect(await (await capture(granted.revision)).json()).toEqual({ captured: false });
	expect(transport).toHaveBeenCalledOnce();
});

it("rejects an expected account mismatch even when both revisions are null", async () => {
	const response = await app(peer).request("/analytics/preference", {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ userId: owner, choice: "granted", revision: null, version: ANALYTICS_CONSENT_VERSION }),
	});

	expect(response.status).toBe(409);
	expect(await db.select().from(s.analyticsPreference)).toHaveLength(0);
	expect((await app(peer).request(`/analytics/preference?userId=${owner}`)).status).toBe(409);
});

it("retains unmatched deletions for explicit review after bounded retries", async () => {
	await db.insert(s.analyticsDeletion).values({ distinctId: owner });
	transport.mockImplementation(async () =>
		Response.json(
			{
				persons_found: 0,
				persons_deleted: 0,
				persons_queued_for_deletion: 0,
				events_queued_for_deletion: false,
				recordings_queued_for_deletion: false,
				deletion_errors: [],
			},
			{ status: 202 },
		),
	);

	for (let attempt = 0; attempt < 5; attempt++) {
		await db.update(s.analyticsDeletion).set({ nextAttemptAt: new Date(0) });
		expect(await processAnalyticsDeletions()).toBe(1);
	}

	expect(await db.select().from(s.analyticsDeletion)).toEqual([
		expect.objectContaining({ distinctId: owner, attempts: 5, status: "needs_review" }),
	]);
	expect(await processAnalyticsDeletions()).toBe(0);
	expect(transport).toHaveBeenCalledTimes(5);
});

it("does not queue analytics erasure for a rolled-back account deletion", async () => {
	await choose("granted");
	await expect(
		db.transaction(async (tx) => {
			await tx.delete(s.user).where(eq(s.user.id, owner));
			throw new Error("rollback");
		}),
	).rejects.toThrow("rollback");
	expect(await db.select().from(s.analyticsDeletion)).toHaveLength(0);
	expect(await db.select().from(s.analyticsPreference)).toHaveLength(1);
});

it("preserves an earlier refusal when the consent copy changes", async () => {
	await choose("denied");
	await db.update(s.analyticsPreference).set({ version: "2026-09-20" });
	const response = await app().request(`/analytics/preference?userId=${owner}`);
	expect(await response.json()).toMatchObject({ choice: "denied", version: ANALYTICS_CONSENT_VERSION });
	expect(transport).not.toHaveBeenCalled();
});

it("preserves a preexisting legacy deletion when browser preferences change", async () => {
	await db.insert(s.analyticsDeletion).values({ distinctId: owner, attempts: 2 });
	const granted = await (await choose("granted")).json();
	await choose("denied", granted.revision);
	expect(await db.select().from(s.analyticsDeletion).where(eq(s.analyticsDeletion.distinctId, owner))).toEqual([
		expect.objectContaining({ distinctId: owner, attempts: 2, status: "pending" }),
	]);
});

it("retains retired agent identities until account closure and queues all actors transactionally", async () => {
	const retired = crypto.randomUUID();
	const current = crypto.randomUUID();
	await db.insert(s.agentProfile).values(
		[retired, current].map((id) => ({
			id,
			userId: owner,
			name: "Agent",
			username: id,
			createdAt: new Date(),
			updatedAt: new Date(),
		})),
	);
	await db.delete(s.agentProfile).where(eq(s.agentProfile.id, retired));
	expect(await db.select().from(s.analyticsAgentIdentity)).toHaveLength(2);
	expect(await db.select().from(s.analyticsDeletion)).toHaveLength(0);
	await expect(
		db.transaction(async (tx) => {
			await tx.delete(s.user).where(eq(s.user.id, owner));
			throw new Error("rollback");
		}),
	).rejects.toThrow("rollback");
	expect(await db.select().from(s.analyticsAgentIdentity)).toHaveLength(2);
	expect(await db.select().from(s.analyticsDeletion)).toHaveLength(0);
	await db.delete(s.user).where(eq(s.user.id, owner));
	expect(await db.select().from(s.analyticsAgentIdentity)).toHaveLength(0);
	expect((await db.select().from(s.analyticsDeletion)).map((job) => job.distinctId).sort()).toEqual(
		[owner, retired, current].sort(),
	);
});

it("requeues account erasure even if a legacy browser deletion was previously accepted", async () => {
	await db.insert(s.analyticsDeletion).values({ distinctId: owner, status: "accepted", attempts: 2 });
	await db.delete(s.user).where(eq(s.user.id, owner));
	expect(await db.select().from(s.analyticsDeletion)).toEqual([
		expect.objectContaining({ distinctId: owner, status: "pending", attempts: 0 }),
	]);
});

it("uses targeted indexes when retained analytics history dominates the tables", async () => {
	await client.exec(`
		INSERT INTO analytics_deletion (distinct_id, status, next_attempt_at)
		SELECT gen_random_uuid(), 'accepted', now() - interval '1 day' FROM generate_series(1, 10000);
		INSERT INTO analytics_deletion (distinct_id) VALUES (gen_random_uuid());
		ANALYZE analytics_deletion;
	`);

	const deletionPlan = await client.query(
		"EXPLAIN (FORMAT JSON) SELECT * FROM analytics_deletion WHERE status = $1 AND next_attempt_at <= $2 ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED",
		["pending", new Date()],
	);

	expect(JSON.stringify(deletionPlan.rows)).toContain("analytics_deletion_status_next_attempt_idx");
	await client.query(
		"INSERT INTO analytics_agent_identity (agent_profile_id, user_id) SELECT gen_random_uuid(), $1::uuid FROM generate_series(1, 10000)",
		[owner],
	);
	await db.insert(s.analyticsAgentIdentity).values({ agentProfileId: crypto.randomUUID(), userId: peer });
	await client.exec("ANALYZE analytics_agent_identity");

	const identityPlan = await client.query(
		"EXPLAIN (FORMAT JSON) SELECT * FROM analytics_agent_identity WHERE user_id = $1",
		[peer],
	);

	expect(JSON.stringify(identityPlan.rows)).toContain("analytics_agent_identity_user_id_idx");
});

it("refreshes browser person properties from the database, not a stale session", async () => {
	const granted = await (await choose("granted")).json();
	await capture(granted.revision);
	await db
		.update(s.user)
		.set({ name: "Updated", email: "updated@example.test", username: "updated" })
		.where(eq(s.user.id, owner));
	await capture(granted.revision);
	const payload = JSON.parse(String(transport.mock.calls.at(-1)?.[1]?.body));
	expect(payload.batch[0].properties.$set).toEqual({
		name: "Updated",
		email: "updated@example.test",
		username: "updated",
		owner_user_id: owner,
		actor_type: "human",
	});
});

it("captures existing grants under the user ID and retires only their legacy identity on withdrawal", async () => {
	const granted = await (await choose("granted")).json();
	const legacyId = crypto.randomUUID();
	await db.update(s.analyticsPreference).set({ distinctId: legacyId });
	expect(await (await capture(granted.revision)).json()).toEqual({ captured: true });
	expect(JSON.parse(String(transport.mock.calls[0][1]?.body)).batch[1].distinct_id).toBe(owner);
	await choose("denied", granted.revision);
	expect((await db.select().from(s.analyticsDeletion)).map((job) => job.distinctId)).toEqual([legacyId]);
});

it("queues the shared user identity on account deletion after browser withdrawal", async () => {
	const granted = await (await choose("granted")).json();
	await choose("denied", granted.revision);
	expect(await db.select().from(s.analyticsDeletion)).toEqual([]);
	await db.delete(s.user).where(eq(s.user.id, owner));
	expect((await db.select().from(s.analyticsDeletion)).map((job) => job.distinctId)).toEqual([owner]);
});

it("requires fresh browser consent for shared-identity retention", async () => {
	const granted = await (await choose("granted")).json();
	await db.update(s.analyticsPreference).set({ version: "2026-09-21.1", distinctId: crypto.randomUUID() });
	expect(await (await app().request(`/analytics/preference?userId=${owner}`)).json()).toMatchObject({
		choice: "unknown",
	});
	expect(await (await capture(granted.revision)).json()).toEqual({ captured: false });
	expect(transport).not.toHaveBeenCalled();
	const renewed = await (await choose("granted", granted.revision)).json();
	expect(await (await capture(renewed.revision)).json()).toEqual({ captured: true });
});
