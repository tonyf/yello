import * as schema from "@server/db/schema";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, test, vi } from "vitest";

process.env.DATABASE_URL ??= "postgresql://yello:yello@127.0.0.1:1/yello";
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.BETTER_AUTH_SECRET = "device-session-guard-test-secret";

const testDbPromise = vi.hoisted(async () => {
	const { createTestDb } = await import("../helpers/test-db");
	return createTestDb();
});

vi.mock("@server/db", async () => ({ db: (await testDbPromise).db }));

const { auth } = await import("../../src/features/auth/auth");
const { db } = await testDbPromise;

const BASE = "http://localhost:3000/api/auth";

function post(path: string, body: unknown, token?: string) {
	return auth.handler(
		new Request(`${BASE}${path}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...(token ? { authorization: `Bearer ${token}` } : {}),
			},
			body: JSON.stringify(body),
		}),
	);
}

function get(path: string, token: string) {
	return auth.handler(new Request(`${BASE}${path}`, { headers: { authorization: `Bearer ${token}` } }));
}

let userId: string;
let deviceToken: string;

beforeAll(async () => {
	userId = `user-${crypto.randomUUID()}`;
	await db.insert(schema.user).values({
		id: userId,
		name: "Device Owner",
		username: userId,
		email: `${userId}@example.test`,
		emailVerified: true,
	});

	const codeResponse = await post("/device/code", { client_id: "yello-tui" });
	expect(codeResponse.status).toBe(200);
	const { device_code } = (await codeResponse.json()) as { device_code: string };

	// Approve directly in the database; the browser approval UI is out of scope here.
	await db
		.update(schema.deviceCode)
		.set({ status: "approved", userId })
		.where(eq(schema.deviceCode.deviceCode, device_code));

	const tokenResponse = await post("/device/token", {
		grant_type: "urn:ietf:params:oauth:grant-type:device_code",
		device_code,
		client_id: "yello-tui",
	});
	expect(tokenResponse.status).toBe(200);
	deviceToken = ((await tokenResponse.json()) as { access_token: string }).access_token;
});

describe("device session guard", () => {
	test("stamps the device flow's client id onto the minted session", async () => {
		const [row] = await db
			.select({ clientId: schema.session.clientId })
			.from(schema.session)
			.where(eq(schema.session.token, deviceToken));
		expect(row?.clientId).toBe("yello-tui");
	});

	test("allowlisted endpoints keep working over the bearer token", async () => {
		const sessionResponse = await get("/get-session", deviceToken);
		expect(sessionResponse.status).toBe(200);
		const session = (await sessionResponse.json()) as { session: { clientId?: string | null } };
		expect(session.session.clientId).toBe("yello-tui");

		const organizations = await get("/organization/list", deviceToken);
		expect(organizations.status).toBe(200);

		// The org switcher's endpoint: yello orgs use drives set-active over the bearer token.
		const setActive = await post("/organization/set-active", { organizationId: null }, deviceToken);
		expect(setActive.status).toBe(200);
	});

	test("denies account mutation for the device session", async () => {
		const response = await post("/update-user", { name: "hijacked" }, deviceToken);
		expect(response.status).toBe(403);
	});

	test("denies device approval for the device session (leaked-token property)", async () => {
		const codeResponse = await post("/device/code", { client_id: "yello-tui" });
		const { user_code } = (await codeResponse.json()) as { user_code: string };
		const response = await post("/device/approve", { userCode: user_code }, deviceToken);
		expect(response.status).toBe(403);
	});

	test("browser-equivalent sessions (null clientId) stay unrestricted", async () => {
		const browserToken = `browser-${crypto.randomUUID()}`;
		const now = new Date();
		await db.insert(schema.session).values({
			id: `session-${crypto.randomUUID()}`,
			token: browserToken,
			userId,
			expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
			createdAt: now,
			updatedAt: now,
		});

		const response = await post("/update-user", { name: "renamed" }, browserToken);
		expect(response.status).toBe(200);
	});
});
