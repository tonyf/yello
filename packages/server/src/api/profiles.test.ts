import type { PGlite } from "@electric-sql/pglite";
import type { AuthType } from "@server/features/auth/middleware";
import { Hono } from "hono";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

vi.mock("@server/features/auth", async () => ({
	...(await import("@server/features/auth/middleware")),
	...(await import("@server/features/auth/agents")),
}));

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

import { dbPool } from "@server/db";
import profiles from "./profiles";

// The isolated DB factory above supplies a PGlite instance instead of the production connection pool.
const client = dbPool as unknown as PGlite;

const owner = "10000000-0000-4000-8000-000000000001";

const stranger = "10000000-0000-4000-8000-000000000002";

const ownerAgent = "20000000-0000-4000-8000-000000000001";

const strangerAgent = "20000000-0000-4000-8000-000000000002";

const runtimeId = "30000000-0000-4000-8000-000000000001";

/** Authenticate as the owner's runtime, holding exactly `capabilities`. */
function request(path: string, viewerId: string, capabilities: string[]) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			// requireAuth resolves the profile itself; only the session is supplied here.
			c.set("agentSession", {
				userId: viewerId,
				user: { id: viewerId },
				agent: {
					id: runtimeId,
					capabilityGrants: capabilities.map((capability) => ({ capability, status: "active" })),
				},
			} as unknown as NonNullable<AuthType["agentSession"]>);
			await next();
		})
		.route("/profiles", profiles)
		.request(`/profiles${path}`);
}

beforeAll(async () => {
	await client.exec(`CREATE TABLE "user" (id uuid PRIMARY KEY, name text, username text, image text, bio text);
		CREATE TABLE agent_profile (
			id uuid PRIMARY KEY, name text, username text, description text, image text, kind text,
			visibility text, user_id uuid REFERENCES "user"(id), organization_id uuid,
			agent_auth_id uuid, created_at timestamp, updated_at timestamp, deleted_at timestamp
		);
		CREATE TABLE agent_auth (id uuid PRIMARY KEY, last_used_at timestamp, expires_at timestamp, status text);
		CREATE TABLE connection ("userAId" uuid, "userBId" uuid);
		CREATE TABLE member (user_id uuid, organization_id uuid);
		INSERT INTO agent_auth VALUES ('${runtimeId}', now(), NULL, 'active');
		INSERT INTO "user" VALUES ('${owner}', 'Owner', 'tony', NULL, NULL), ('${stranger}', 'Stranger', 'dana', NULL, NULL);
		INSERT INTO agent_profile (id, name, username, kind, visibility, user_id, agent_auth_id, created_at)
			VALUES ('${ownerAgent}', 'Worker', 'worker', 'ephemeral', 'private', '${owner}', '${runtimeId}', now()),
			('${strangerAgent}', 'Theirs', 'theirs', 'ephemeral', 'public', '${stranger}', NULL, now());`);
}, 30000);

afterAll(() => client.close());

test("a runtime reads its owner's profile without profile:read but still needs it for anyone else", async () => {
	const ownProfile = await request("/tony", owner, []);

	expect(ownProfile.status).toBe(200);
	expect(await ownProfile.json()).toMatchObject({ profile: { username: "tony" } });

	const otherProfile = await request("/dana", owner, []);

	expect(otherProfile.status).toBe(403);
	expect(await otherProfile.json()).toEqual({ error: "Requires capability profile:read" });

	const granted = await request("/dana", owner, ["profile:read"]);

	expect(granted.status).toBe(200);
	expect(await granted.json()).toMatchObject({ profile: { username: "dana" } });
});

test("the same owner exemption applies to a single agent lookup", async () => {
	const own = await request("/tony/worker", owner, []);

	expect(own.status).toBe(200);
	expect(await own.json()).toMatchObject({ agent: { username: "worker" } });

	const other = await request("/dana/theirs", owner, []);

	expect(other.status).toBe(403);
	expect(await other.json()).toEqual({ error: "Requires capability profile:read" });
});
