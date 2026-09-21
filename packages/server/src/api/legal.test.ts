import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import type { PGlite } from "@electric-sql/pglite";
import type { AuthType } from "@server/features/auth/middleware";
import { captureServerUsage } from "@server/infra/server-usage";
import { betterAuth } from "better-auth";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("@server/infra/server-usage", () => ({ captureServerUsage: vi.fn() }));

vi.mock("@server/db", async () => {
	const { PGlite } = await import("@electric-sql/pglite");
	const { drizzle } = await import("drizzle-orm/pglite");
	const { relations } = await import("@server/db/relations");
	const client = new PGlite();

	return { db: drizzle({ client, relations }), dbPool: client };
});

import { db, dbPool } from "@server/db";
import * as s from "@server/db/schema";
import { requireLegalAcceptance } from "@server/features/auth/legal-middleware";
import { recordAccountCreation, validateSignupLegalAcceptance } from "@server/features/auth/signup-legal";
import {
	hasAcceptedTerms,
	legalScope,
	LEGAL_VERSION,
	legalDocumentDigest,
	legalDocuments,
} from "@server/features/legal";
import { legal } from "./legal";

const client = dbPool as unknown as PGlite;

const owner = "10000000-0000-4000-8000-000000000001";

const peer = "10000000-0000-4000-8000-000000000002";

const org = "20000000-0000-4000-8000-000000000001";

const requestBody = {
	version: LEGAL_VERSION,
	documentDigest: legalDocumentDigest,
	agreeToTerms: true,
	acknowledgePrivacy: true,
	organizationAuthority: false,
};

function app(userId: string | null = owner, organizationId: string | null = null, agent = false) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", userId ? { id: userId, email: "owner@example.test", name: "Owner" } : null);
			c.set("activeOrganizationId", organizationId);
			c.set("agentSession", agent ? ({ userId, agent: { id: "runtime" } } as AuthType["agentSession"]) : null);
			c.set("agent", null);
			await next();
		})
		.route("/legal", legal)
		.get("/billing", (c) => c.json({ available: true }))
		.use("*", requireLegalAcceptance)
		.get("/chat", (c) => c.json({ message: "private content" }))
		.delete("/account", (c) => c.json({ deleted: true }));
}

function accept(server = app(), body = requestBody) {
	return server.request("/legal/accept", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

function signup(legalAcceptance?: unknown) {
	const auth = betterAuth({
		baseURL: "http://localhost:3000",
		secret: "test-secret-at-least-thirty-two-characters-long",
		database: drizzleAdapter(db, { provider: "pg", schema: s }),
		advanced: { database: { generateId: () => crypto.randomUUID() } },
		emailAndPassword: { enabled: true, requireEmailVerification: true },
		databaseHooks: {
			user: { create: { before: validateSignupLegalAcceptance, after: recordAccountCreation } },
		},
	});

	return auth.handler(
		new Request("http://localhost:3000/api/auth/sign-up/email", {
			method: "POST",
			headers: { "content-type": "application/json", origin: "http://localhost:3000" },
			body: JSON.stringify({
				name: "",
				email: "signup@example.test",
				password: "Test-password-123!",
				legalAcceptance,
			}),
		}),
	);
}

beforeAll(async () => {
	const directory = new URL("../../drizzle/", import.meta.url);

	for (const folder of (await readdir(directory)).sort())
		await client.exec(await readFile(new URL(`${folder}/migration.sql`, directory), "utf8"));
}, 30_000);

beforeEach(async () => {
	vi.mocked(captureServerUsage).mockClear();
	vi.stubEnv("YELLO_LEGAL_VERSION", LEGAL_VERSION);
	await db.delete(s.user);
	await db.delete(s.organization);
	await db.delete(s.legalAcceptance);
	await db
		.insert(s.user)
		.values([owner, peer].map((id) => ({ id, email: `${id}@example.test`, name: "Owner", createdAt: new Date() })));
	await db.insert(s.organization).values({ id: org, name: "Example team", slug: "example", createdAt: new Date() });
	await db.insert(s.member).values({ userId: owner, organizationId: org, role: "owner", createdAt: new Date() });
});

afterAll(async () => {
	vi.unstubAllEnvs();
	await client.close();
});

it("offers drafts without making them binding or blocking current users", async () => {
	vi.stubEnv("YELLO_LEGAL_VERSION", "");
	const document = await app(null).request("/legal/documents/terms");
	expect(await document.json()).toEqual({ version: LEGAL_VERSION, published: false, markdown: legalDocuments.terms });
	expect((await app().request("/chat")).status).toBe(200);
	expect((await accept()).status).toBe(409);
	expect(await db.select().from(s.legalAcceptance)).toHaveLength(0);
});

it("provides public signup metadata for only the two v1 documents", async () => {
	expect(await (await app(null).request("/legal/version")).json()).toEqual({
		version: LEGAL_VERSION,
		documentDigest: legalDocumentDigest,
		published: true,
	});
	expect((await app(null).request("/legal/documents/dpa")).status).toBe(400);
});

it("records signup assent through Better Auth before email verification without a second acceptance step", async () => {
	const response = await signup({ version: LEGAL_VERSION, documentDigest: legalDocumentDigest });
	expect(response.status).toBe(200);
	const { user } = await response.json();
	const [record] = await db.select().from(s.legalAcceptance);
	expect(record).toMatchObject({
		scopeId: user.id,
		userId: user.id,
		action: "sign_up_and_agree_to_terms",
		documentDigest: legalDocumentDigest,
	});
	expect(record.acceptedAt).toBeInstanceOf(Date);
	expect(await hasAcceptedTerms(legalScope(user.id))).toBe(true);
	expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith({ event: "account_created" }, { userId: user!.id });
});

it("rejects stale signup terms before creating an account", async () => {
	const response = await signup({ version: LEGAL_VERSION, documentDigest: "outdated" });
	expect(response.status).toBe(409);
	expect(captureServerUsage).not.toHaveBeenCalled();
	expect(await db.query.user.findFirst({ where: { email: { eq: "signup@example.test" } } })).toBeUndefined();
	expect(await db.select().from(s.legalAcceptance)).toHaveLength(0);
});

it("does not infer assent from an older signup client or unpublished text", async () => {
	const response = await signup();
	expect(response.status).toBe(200);
	const { user } = await response.json();
	expect(await hasAcceptedTerms(legalScope(user.id))).toBe(false);
	await db.delete(s.user);
	vi.stubEnv("YELLO_LEGAL_VERSION", "");
	expect((await signup({ version: LEGAL_VERSION, documentDigest: legalDocumentDigest })).status).toBe(200);
	expect(await db.select().from(s.legalAcceptance)).toHaveLength(0);
});

it("keeps the acceptance gate closed if saving signup evidence fails", async () => {
	await client.exec(`CREATE FUNCTION fail_legal_record() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'evidence store unavailable'; END; $$;
		CREATE TRIGGER reject_legal_record BEFORE INSERT ON legal_acceptance FOR EACH ROW EXECUTE FUNCTION fail_legal_record();`);

	try {
		expect(
			(await signup({ version: LEGAL_VERSION, documentDigest: legalDocumentDigest })).status,
		).toBeGreaterThanOrEqual(400);
		const user = await db.query.user.findFirst({ where: { email: { eq: "signup@example.test" } } });
		expect(user).toBeDefined();
		expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith({ event: "account_created" }, { userId: user!.id });
		expect(await hasAcceptedTerms(legalScope(user!.id))).toBe(false);
	} finally {
		await client.exec("DROP TRIGGER reject_legal_record ON legal_acceptance; DROP FUNCTION fail_legal_record();");
	}
});

it("blocks new and existing users until their own affirmative act is recorded", async () => {
	expect((await app().request("/chat")).status).toBe(403);
	expect((await accept()).status).toBe(200);
	const [record] = await db.select().from(s.legalAcceptance);
	expect(record).toMatchObject({
		scopeType: "user",
		scopeId: owner,
		userId: owner,
		version: LEGAL_VERSION,
		documentDigest: legalDocumentDigest,
	});
	expect(record.acceptedAt.getTime()).toBeLessThanOrEqual(Date.now());
	expect((await app().request("/chat")).status).toBe(200);
	expect((await app(peer).request("/chat")).status).toBe(403);
	await accept();
	expect(await db.select().from(s.legalAcceptance)).toEqual([record]);
});

it("accepts the revised version without replacing earlier acceptance evidence", async () => {
	const previousVersion = "2026-09-18";

	const documents = await Promise.all(
		["terms", "privacy"].map(async (name) => [
			name,
			await readFile(new URL(`../../legal/${previousVersion}/${name}.md`, import.meta.url), "utf8"),
		]),
	);

	const previousDigest = createHash("sha256").update(JSON.stringify(documents)).digest("hex");

	const [previous] = await db
		.insert(s.legalAcceptance)
		.values({ ...legalScope(owner), userId: owner, version: previousVersion, documentDigest: previousDigest })
		.returning();

	expect((await app().request("/chat")).status).toBe(403);
	expect((await accept()).status).toBe(200);
	expect((await app().request("/chat")).status).toBe(200);
	const records = await db.select().from(s.legalAcceptance);
	expect(records).toHaveLength(2);
	expect(records).toContainEqual(previous);
	expect(records).toContainEqual(
		expect.objectContaining({ version: LEGAL_VERSION, documentDigest: legalDocumentDigest }),
	);
});

it("rejects unchecked, stale, forged, anonymous, and agent acceptance", async () => {
	for (const body of [
		{ ...requestBody, agreeToTerms: false },
		{ ...requestBody, userId: peer },
	])
		expect((await accept(app(), body as typeof requestBody)).status).toBe(400);
	expect((await accept(app(), { ...requestBody, version: "old" })).status).toBe(409);
	expect((await accept(app(), { ...requestBody, documentDigest: "stale" })).status).toBe(409);
	expect((await accept(app(null))).status).toBe(401);
	expect((await accept(app(owner, null, true))).status).toBe(401);
	expect(await db.select().from(s.legalAcceptance)).toHaveLength(0);
});

it("requires organization authority and keeps personal and organization assent separate", async () => {
	expect((await accept(app(owner, org))).status).toBe(403);
	expect((await accept(app(peer, org), { ...requestBody, organizationAuthority: true })).status).toBe(403);
	expect((await accept(app(owner, org), { ...requestBody, organizationAuthority: true })).status).toBe(200);
	expect((await app(owner, org).request("/chat")).status).toBe(200);
	expect((await app().request("/chat")).status).toBe(403);
});

it("keeps billing and deletion available and retains minimal evidence after closure", async () => {
	expect((await app().request("/billing")).status).toBe(200);
	expect((await app().request("/account", { method: "DELETE" })).status).toBe(200);
	await accept();
	await db.delete(s.user);
	expect(await db.select().from(s.legalAcceptance)).toHaveLength(1);
});
