import { generateKeypair, signHostJWT } from "@auth/agent";
import { count, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Keep this integration test on the real Better Auth handler, Agent Auth
// plugin, relations-v2 adapter, and PostgreSQL database. The username plugin
// is unrelated to registration and currently cannot be initialized by
// Vitest's Bun worker due to its Zod export interop.
vi.mock("@server/protocol/username", () => ({ usernamePluginOptions: {} }));

const testDatabaseUrl = process.env.AGENT_BIND_TEST_DATABASE_URL;

const enabled = Boolean(testDatabaseUrl?.match(/\/yello_agent_bind_test(?:\?|$)/));

if (process.env.AGENT_BIND_REQUIRE_DATABASE === "1" && !enabled) {
	throw new Error("AGENT_BIND_TEST_DATABASE_URL must target a dedicated database named yello_agent_bind_test");
}

const baseUrl = "http://agent-registration.test";

const issuer = `${baseUrl}/api/auth`;

const hostThumbprint = "sdk-host-jwk-thumbprint-not-a-uuid-value";

const probeAgentName = "Host UUID mismatch registration probe";

const probeHostName = "host-uuid-mismatch-registration-probe";

const validAgentName = "SDK registration integration probe";

const validHostName = "sdk-registration-integration-probe";

const probeNames = [probeAgentName, validAgentName];

const probeHostNames = [probeHostName, validHostName];

function encodeJwtPart(value: unknown) {
	return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function nonVerifiableHostJwt() {
	return [
		encodeJwtPart({ alg: "EdDSA", typ: "host+jwt", kid: hostThumbprint }),
		encodeJwtPart({
			iss: hostThumbprint,
			sub: hostThumbprint,
			aud: issuer,
			host_name: probeHostName,
			iat: Math.floor(Date.now() / 1_000),
			exp: Math.floor(Date.now() / 1_000) + 60,
			jti: "host-uuid-mismatch-registration-probe",
		}),
		"invalid-signature",
	].join(".");
}

describe.skipIf(!enabled)("agent registration PostgreSQL contract", () => {
	let auth: (typeof import("./auth"))["auth"];
	let db: (typeof import("@server/db"))["db"];
	let dbPool: (typeof import("@server/db"))["dbPool"];
	let schema: typeof import("@server/db/schema");

	const originalEnv = {
		databaseUrl: process.env.DATABASE_URL,
		betterAuthUrl: process.env.BETTER_AUTH_URL,
		betterAuthSecret: process.env.BETTER_AUTH_SECRET,
		webUrl: process.env.WEB_URL,
	};

	beforeAll(async () => {
		if (!testDatabaseUrl) return;
		process.env.DATABASE_URL = testDatabaseUrl;
		process.env.BETTER_AUTH_URL = baseUrl;
		process.env.BETTER_AUTH_SECRET = "agent-registration-postgres-test-secret";
		process.env.WEB_URL = baseUrl;

		({ db, dbPool } = await import("@server/db"));
		schema = await import("@server/db/schema");
		({ auth } = await import("./auth"));
	}, 30_000);

	async function cleanProbeRows() {
		const agents = await db
			.select({ id: schema.agentAuth.id })
			.from(schema.agentAuth)
			.where(inArray(schema.agentAuth.name, probeNames));

		const agentIds = agents.map(({ id }) => id);

		if (agentIds.length > 0) {
			await db.delete(schema.agentProfile).where(inArray(schema.agentProfile.agentAuthId, agentIds));
		}

		await db.delete(schema.agentAuth).where(inArray(schema.agentAuth.name, probeNames));
		await db.delete(schema.agentHost).where(inArray(schema.agentHost.name, probeHostNames));
	}

	async function registrationRowCounts() {
		const [hosts, agents, grants, approvals, profiles] = await Promise.all([
			db.select({ value: count() }).from(schema.agentHost),
			db.select({ value: count() }).from(schema.agentAuth),
			db.select({ value: count() }).from(schema.agentCapabilityGrant),
			db.select({ value: count() }).from(schema.approvalRequest),
			db.select({ value: count() }).from(schema.agentProfile),
		]);

		return {
			hosts: Number(hosts[0]?.value ?? 0),
			agents: Number(agents[0]?.value ?? 0),
			grants: Number(grants[0]?.value ?? 0),
			approvals: Number(approvals[0]?.value ?? 0),
			profiles: Number(profiles[0]?.value ?? 0),
		};
	}

	beforeEach(cleanProbeRows);
	afterEach(cleanProbeRows);

	afterAll(async () => {
		if (enabled && db) await cleanProbeRows();

		if (enabled && dbPool) await dbPool.close();

		for (const [name, value] of [
			["DATABASE_URL", originalEnv.databaseUrl],
			["BETTER_AUTH_URL", originalEnv.betterAuthUrl],
			["BETTER_AUTH_SECRET", originalEnv.betterAuthSecret],
			["WEB_URL", originalEnv.webUrl],
		] as const) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	}, 30_000);

	it("rejects an SDK-style non-UUID host issuer without writing registration state", async () => {
		const before = await registrationRowCounts();

		const response = await auth.handler(
			new Request(`${issuer}/agent/register`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${nonVerifiableHostJwt()}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					name: probeAgentName,
					host_name: probeHostName,
					mode: "delegated",
				}),
			}),
		);

		expect(response.status).toBe(401);
		expect(await registrationRowCounts()).toEqual(before);
	}, 30_000);

	it("registers an SDK-signed host and agent as pending, then removes all probe state", async () => {
		const before = await registrationRowCounts();
		const hostKeypair = await generateKeypair();
		const agentKeypair = await generateKeypair();

		const hostJwt = await signHostJWT({
			hostKeypair,
			agentPublicKey: agentKeypair.publicKey,
			audience: issuer,
			hostName: validHostName,
		});

		const response = await auth.handler(
			new Request(`${issuer}/agent/register`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${hostJwt}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					name: validAgentName,
					host_name: validHostName,
					mode: "delegated",
					capabilities: ["profile:read"],
				}),
			}),
		);

		expect(response.status).toBe(200);

		const body = (await response.json()) as {
			agent_id: string;
			host_id: string;
			status: string;
			agent_capability_grants: Array<{ capability?: string; status?: string }>;
			approval?: { method?: string; device_code?: string };
		};

		expect(body).toMatchObject({
			status: "pending",
			approval: { method: "device_authorization" },
		});
		expect(body.agent_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
		expect(body.host_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
		expect(body.host_id).not.toBe(hostKeypair.publicKey.kid);
		expect(body.agent_capability_grants).toEqual([
			expect.objectContaining({ capability: "profile:read", status: "pending" }),
		]);

		const host = await db.query.agentHost.findFirst({ where: { id: { eq: body.host_id } } });
		const agent = await db.query.agentAuth.findFirst({ where: { id: { eq: body.agent_id } } });

		const grants = await db.query.agentCapabilityGrant.findMany({
			where: { agentId: { eq: body.agent_id } },
		});

		const approvals = await db.query.approvalRequest.findMany({
			where: { agentId: { eq: body.agent_id } },
		});

		const profiles = await db.query.agentProfile.findMany({
			where: { agentAuthId: { eq: body.agent_id } },
		});

		expect(host).toMatchObject({
			id: body.host_id,
			name: validHostName,
			kid: hostKeypair.publicKey.kid,
			status: "pending",
		});
		expect(agent).toMatchObject({
			id: body.agent_id,
			name: validAgentName,
			hostId: body.host_id,
			kid: agentKeypair.publicKey.kid,
			status: "pending",
			mode: "delegated",
		});
		expect(grants).toHaveLength(1);
		expect(grants[0]).toMatchObject({ capability: "profile:read", status: "pending" });
		expect(approvals).toHaveLength(1);
		expect(approvals[0]).toMatchObject({
			id: body.approval?.device_code,
			agentId: body.agent_id,
			hostId: body.host_id,
			method: "device_authorization",
			status: "pending",
		});
		expect(profiles).toHaveLength(0);

		await cleanProbeRows();
		expect(await registrationRowCounts()).toEqual(before);
	}, 30_000);
});
