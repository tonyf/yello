import { readdir, readFile } from "node:fs/promises";
import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import type { PGlite } from "@electric-sql/pglite";
import type { AuthType } from "@server/features/auth/middleware";
import { betterAuth } from "better-auth";
import { bearer } from "better-auth/plugins";
import { deviceAuthorization } from "better-auth/plugins/device-authorization";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import { cliLoginPlugin, recordCliLogin } from "@server/features/auth/cli-login";
import { setup } from "./setup";

const client = dbPool as unknown as PGlite;

const viewer = "10000000-0000-4000-8000-000000000001";

const peer = "10000000-0000-4000-8000-000000000002";

const stranger = "10000000-0000-4000-8000-000000000003";

const now = new Date();

function createTestAuth() {
	return betterAuth({
		baseURL: "http://setup.test",
		secret: "setup-test-secret-that-is-long-enough",
		database: drizzleAdapter(db, { provider: "pg", schema: s }),
		advanced: { database: { generateId: () => crypto.randomUUID() } },
		rateLimit: { enabled: false },
		databaseHooks: { session: { create: { after: recordCliLogin } } },
		plugins: [cliLoginPlugin(), bearer(), deviceAuthorization({ validateClient: (id) => id === "yello-cli" })],
	});
}

function request(userId: string | null = viewer, agent = false) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", userId ? { id: userId, name: "Viewer", email: "viewer@example.test" } : null);
			c.set("agent", null);
			// Exercise the real human-only boundary without creating runtime credentials.
			c.set("agentSession", agent ? ({ agent: { id: "runtime" } } as AuthType["agentSession"]) : null);
			c.set("activeOrganizationId", null);
			await next();
		})
		.route("/setup", setup)
		.request("/setup");
}

beforeAll(async () => {
	const directory = new URL("../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
}, 30_000);

beforeEach(async () => {
	await db.delete(s.deviceCode);
	await db.delete(s.user);
	await db.insert(s.user).values(
		[viewer, peer, stranger].map((id, index) => ({
			id,
			name: `Person ${index}`,
			email: `person${index}@example.test`,
			createdAt: now,
		})),
	);
});

afterAll(() => client.close());

const incomplete = { cliLoggedIn: false, hasAgent: false, hasPublicAgent: false, hasConnection: false };

async function createRuntime(userId: string) {
	const [host] = await db.insert(s.agentHost).values({ userId, createdAt: now, updatedAt: now }).returning();

	const [runtime] = await db
		.insert(s.agentAuth)
		.values({
			name: "Runtime",
			userId,
			hostId: host.id,
			publicKey: "test-key",
			status: "active",
			createdAt: now,
			updatedAt: now,
		})
		.returning();

	return runtime;
}

it("only reports the signed-in owner's live records", async () => {
	await db.update(s.user).set({ cliLoggedInAt: now }).where(eq(s.user.id, peer));
	const peerRuntime = await createRuntime(peer);
	await db.insert(s.agentProfile).values({
		userId: peer,
		agentAuthId: peerRuntime.id,
		name: "Peer agent",
		username: "peer-agent",
		kind: "persistent",
		visibility: "public",
		createdAt: now,
	});
	await db.insert(s.connection).values({ userAId: peer, userBId: stranger });
	const response = await request();
	expect(response.headers.get("Cache-Control")).toBe("no-store");
	expect(await response.json()).toEqual(incomplete);

	await db.update(s.user).set({ cliLoggedInAt: now }).where(eq(s.user.id, viewer));
	const runtime = await createRuntime(viewer);

	const [agent] = await db
		.insert(s.agentProfile)
		.values({
			userId: viewer,
			agentAuthId: runtime.id,
			name: "Mine",
			username: "mine",
			kind: "persistent",
			visibility: "private",
			createdAt: now,
		})
		.returning();

	expect(await (await request()).json()).toEqual({ ...incomplete, cliLoggedIn: true, hasAgent: true });
	await db.update(s.agentProfile).set({ visibility: "public" }).where(eq(s.agentProfile.id, agent.id));
	await db.insert(s.connection).values({ userAId: viewer, userBId: peer });
	expect(await (await request()).json()).toEqual({
		cliLoggedIn: true,
		hasAgent: true,
		hasPublicAgent: true,
		hasConnection: true,
	});

	await db.delete(s.connection);
	await db.delete(s.agentProfile).where(eq(s.agentProfile.id, agent.id));
	expect(await (await request()).json()).toEqual({ ...incomplete, cliLoggedIn: true });
});

it.each(["persistent", "ephemeral"] as const)(
	"requires a bound active or session-ended runtime for the coding-tool step (%s)",
	async (kind) => {
		const [profile] = await db
			.insert(s.agentProfile)
			.values({ userId: viewer, name: "Mine", username: "mine", kind, visibility: "public", createdAt: now })
			.returning();

		const profileOnly = { ...incomplete, hasPublicAgent: kind === "persistent" };
		expect(await (await request()).json()).toEqual(profileOnly);
		const runtime = await createRuntime(viewer);
		// An authorized runtime only satisfies this step after it is bound to an owned profile.
		expect(await (await request()).json()).toEqual(profileOnly);
		await db.update(s.agentProfile).set({ agentAuthId: runtime.id }).where(eq(s.agentProfile.id, profile.id));
		expect(await (await request()).json()).toEqual({ ...incomplete, hasAgent: true, hasPublicAgent: true });

		for (const state of [
			{ status: "pending", expiresAt: null },
			{ status: "revoked", expiresAt: null },
		]) {
			await db.update(s.agentAuth).set(state).where(eq(s.agentAuth.id, runtime.id));
			expect(await (await request()).json()).toEqual(profileOnly);
		}

		// An ended session's runtime stays expired until a resume reactivates it.
		await db.update(s.agentAuth).set({ status: "expired", expiresAt: null }).where(eq(s.agentAuth.id, runtime.id));
		expect(await (await request()).json()).toEqual({ ...incomplete, hasAgent: true, hasPublicAgent: true });

		await db.update(s.agentAuth).set({ status: "active", expiresAt: null }).where(eq(s.agentAuth.id, runtime.id));
		expect(await (await request()).json()).toEqual({ ...incomplete, hasAgent: true, hasPublicAgent: true });
		await db.update(s.agentProfile).set({ agentAuthId: null }).where(eq(s.agentProfile.id, profile.id));
		expect(await (await request()).json()).toEqual(profileOnly);
	},
);

it("does not count pending requests or retired ephemeral profiles as completion", async () => {
	await db.insert(s.connectionRequest).values({ fromUserId: viewer, toUserId: peer, sendApprovedAt: now });
	await db.insert(s.agentProfile).values({
		userId: viewer,
		name: "Retired",
		username: "retired",
		kind: "ephemeral",
		visibility: "public",
		createdAt: now,
	});
	expect(await (await request()).json()).toEqual(incomplete);
	await db.insert(s.connection).values({ userAId: viewer, userBId: peer });
	expect((await (await request(peer)).json()).hasConnection).toBe(true);
});

it("rejects signed-out and agent callers", async () => {
	expect((await request(null)).status).toBe(401);
	expect((await request(viewer, true)).status).toBe(403);
});

it("records only completed CLI device logins and retains the first timestamp after session deletion", async () => {
	const auth = createTestAuth();

	async function redeem(status: string, code: string) {
		await db.insert(s.deviceCode).values({
			deviceCode: code,
			userCode: code,
			userId: viewer,
			clientId: "yello-cli",
			status,
			expiresAt: new Date(Date.now() + 60_000),
		});

		return auth.handler(
			new Request("http://setup.test/api/auth/device/token", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					client_id: "yello-cli",
					device_code: code,
					grant_type: "urn:ietf:params:oauth:grant-type:device_code",
				}),
			}),
		);
	}

	await recordCliLogin({ userId: viewer }, { path: "/sign-in/email", body: { client_id: "yello-cli" } });
	await recordCliLogin({ userId: viewer }, { path: "/device/token", body: { client_id: "another-client" } });
	expect((await redeem("pending", "pending-code")).status).toBe(400);
	expect((await redeem("denied", "denied-code")).status).toBe(400);
	expect((await (await request()).json()).cliLoggedIn).toBe(false);

	expect((await redeem("approved", "approved-code")).status).toBe(200);
	expect((await (await request()).json()).cliLoggedIn).toBe(true);
	const [first] = await db.select({ at: s.user.cliLoggedInAt }).from(s.user).where(eq(s.user.id, viewer));
	expect(await db.select().from(s.deviceCode).where(eq(s.deviceCode.deviceCode, "approved-code"))).toHaveLength(0);
	await db.delete(s.session).where(eq(s.session.userId, viewer));
	expect((await redeem("approved", "another-code")).status).toBe(200);
	const [again] = await db.select({ at: s.user.cliLoggedInAt }).from(s.user).where(eq(s.user.id, viewer));
	expect(again.at).toEqual(first.at);
	expect((await (await request()).json()).cliLoggedIn).toBe(true);
});

it("recognizes existing CLI sessions through HTTP and internal session validation without another device login", async () => {
	const auth = createTestAuth();
	const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1_000);
	await db.insert(s.session).values({
		userId: viewer,
		token: "existing-cli-session",
		createdAt: old,
		updatedAt: old,
		expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1_000),
	});
	expect((await (await request()).json()).cliLoggedIn).toBe(false);

	const response = await auth.handler(
		new Request("http://setup.test/api/auth/get-session", {
			headers: { authorization: "Bearer existing-cli-session" },
		}),
	);

	expect(response.status).toBe(200);
	expect((await response.json()).user.id).toBe(viewer);
	expect((await (await request()).json()).cliLoggedIn).toBe(true);
	expect((await (await request(peer)).json()).cliLoggedIn).toBe(false);
	const [first] = await db.select({ at: s.user.cliLoggedInAt }).from(s.user).where(eq(s.user.id, viewer));
	// The CLI saves the signed token returned when Better Auth refreshes its session.
	const rotatedToken = response.headers.get("set-auth-token");
	expect(rotatedToken).toBeTruthy();
	const headers = new Headers({ authorization: `Bearer ${rotatedToken}` });
	expect((await auth.api.getSession({ headers }))?.user.id).toBe(viewer);
	expect((await db.select({ at: s.user.cliLoggedInAt }).from(s.user).where(eq(s.user.id, viewer)))[0].at).toEqual(
		first.at,
	);
	await db.update(s.user).set({ cliLoggedInAt: null }).where(eq(s.user.id, viewer));
	// Browser sessions and malformed credentials must not complete CLI setup.
	const cookie = `better-auth.session_token=${rotatedToken}`;

	expect((await auth.api.getSession({ headers: new Headers({ cookie }) }))?.user.id).toBe(viewer);

	const nonCliHeaders: Record<string, string>[] = [
		{ cookie },
		{ cookie, authorization: "Bearer invalid.signature" },
		{ cookie, authorization: "Bearer existing-cli-session.invalid-signature" },
		{ authorization: "Bearer unknown-session" },
		{ authorization: "Bearer invalid.signature" },
		{},
	];

	for (const requestHeaders of nonCliHeaders) {
		await auth.api.getSession({ headers: new Headers(requestHeaders) });
		expect((await (await request()).json()).cliLoggedIn).toBe(false);
	}

	expect((await auth.api.getSession({ headers }))?.user.id).toBe(viewer);
	expect((await (await request()).json()).cliLoggedIn).toBe(true);
	await db.delete(s.session).where(eq(s.session.userId, viewer));
	expect((await (await request()).json()).cliLoggedIn).toBe(true);
});

it("does not count expired CLI sessions", async () => {
	const auth = createTestAuth();
	await db.insert(s.session).values({
		userId: viewer,
		token: "expired-cli-session",
		createdAt: now,
		updatedAt: now,
		expiresAt: new Date(Date.now() - 60_000),
	});
	expect(
		await auth.api.getSession({ headers: new Headers({ authorization: "Bearer expired-cli-session" }) }),
	).toBeNull();
	expect((await (await request()).json()).cliLoggedIn).toBe(false);
});
