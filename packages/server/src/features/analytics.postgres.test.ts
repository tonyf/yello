import { ANALYTICS_CONSENT_VERSION } from "@server/protocol/analytics";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({ capture: vi.fn() }));

vi.mock("@server/infra/posthog", () => ({
	captureProductEvent: provider.capture,
	postHogConfiguration: () => ({ configured: true }),
}));

vi.mock("@server/db", async () => {
	const { Pool } = await import("pg");
	const { drizzle } = await import("drizzle-orm/node-postgres");
	const pool = new Pool({ connectionString: process.env.ANALYTICS_TEST_DATABASE_URL, max: 4 });

	return { db: drizzle({ client: pool }), dbPool: { close: () => pool.end() }, testPool: pool };
});

const testUrl = process.env.ANALYTICS_TEST_DATABASE_URL;

const enabled = Boolean(testUrl?.match(/\/yello_analytics_test(?:\?|$)/));

if (process.env.ANALYTICS_REQUIRE_DATABASE === "1" && !enabled)
	throw new Error("Use a dedicated yello_analytics_test database");

describe.skipIf(!enabled)("analytics consent across PostgreSQL connections", () => {
	let db: (typeof import("@server/db"))["db"];
	let dbPool: (typeof import("@server/db"))["dbPool"];
	let pool: import("pg").Pool;
	let schema: typeof import("@server/db/schema");
	let analytics: typeof import("./analytics");
	const owner = "10000000-0000-4000-8000-000000000001";
	beforeAll(async () => {
		const connection = await import("@server/db");
		({ db, dbPool } = connection);
		// The test's module factory adds the underlying independent-connection pool.
		pool = (connection as typeof connection & { testPool: import("pg").Pool }).testPool;
		schema = await import("@server/db/schema");
		analytics = await import("./analytics");
	});
	beforeEach(async () => {
		await db.delete(schema.user);
		await db.delete(schema.analyticsDeletion);
		await db
			.insert(schema.user)
			.values({ id: owner, name: "Consent test", email: "consent@example.test", createdAt: new Date() });
		provider.capture.mockReset().mockResolvedValue(true);
	});
	afterAll(async () => {
		await dbPool.close();
	});

	it("serializes simultaneous first choices instead of silently overwriting consent", async () => {
		const results = await Promise.allSettled([
			analytics.setAnalyticsPreference(owner, {
				choice: "granted",
				revision: null,
				version: ANALYTICS_CONSENT_VERSION,
			}),
			analytics.setAnalyticsPreference(owner, {
				choice: "denied",
				revision: null,
				version: ANALYTICS_CONSENT_VERSION,
			}),
		]);

		expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
		expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { status: 409 } });
		expect(await db.select().from(schema.analyticsPreference)).toHaveLength(1);
		expect(await db.select().from(schema.analyticsConsentRecord)).toHaveLength(1);
	});

	it("blocks withdrawal on the in-flight send and rejects all sends after it commits", async () => {
		const granted = await analytics.setAnalyticsPreference(owner, {
			choice: "granted",
			revision: null,
			version: ANALYTICS_CONSENT_VERSION,
		});

		if (!granted.revision) throw new Error("Expected a consent revision");

		let finish: () => void = () => {
			throw new Error("Capture has not started");
		};

		provider.capture.mockImplementationOnce(
			() =>
				new Promise<boolean>((resolve) => {
					finish = () => resolve(true);
				}),
		);
		const sending = analytics.captureConsentedEvent(owner, granted.revision, { event: "page_view", page: "chats" });
		await vi.waitFor(() => expect(provider.capture).toHaveBeenCalledOnce());
		let withdrawn = false;

		const withdrawing = analytics
			.setAnalyticsPreference(owner, {
				choice: "denied",
				revision: granted.revision,
				version: ANALYTICS_CONSENT_VERSION,
			})
			.then((result) => {
				withdrawn = true;

				return result;
			});

		try {
			await vi.waitFor(
				async () => {
					const result = await pool.query<{ blocked: boolean }>(
						"SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock') AS blocked",
					);

					expect(result.rows[0]?.blocked).toBe(true);
				},
				{ timeout: 5_000 },
			);
			expect(withdrawn).toBe(false);
		} finally {
			finish();
		}

		expect(await sending).toBe(true);
		expect((await withdrawing).choice).toBe("denied");
		expect(
			await analytics.captureConsentedEvent(owner, granted.revision, { event: "page_view", page: "chats" }),
		).toBe(false);
		expect(provider.capture).toHaveBeenCalledOnce();
	});
});
