import { gunzipSync } from "node:zlib";
import type { ServerUsageEvent } from "@server/protocol/server-usage";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

beforeEach(() => {
	vi.resetModules();
	vi.stubEnv("POSTHOG_API_KEY", "phc_test");
	vi.stubEnv("POSTHOG_HOST", "https://analytics.example.test");
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it("sends individual unlinked events through the real SDK and drains them on shutdown", async () => {
	const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
	vi.stubGlobal("fetch", fetch);
	const { captureServerUsage, shutdownServerUsage } = await import("./server-usage");
	const start = Date.now();

	for (let i = 0; i < 3; i++) captureServerUsage({ event: "chat_message_committed", relationship: "same_owner" });
	// Capture queues synchronously without waiting on a provider.
	expect(fetch).not.toHaveBeenCalled();
	await shutdownServerUsage();
	expect(fetch).toHaveBeenCalledOnce();
	const [url, options] = fetch.mock.calls[0] as unknown as [string, RequestInit];
	expect(url).toBe("https://analytics.example.test/batch/");
	const payload = JSON.parse(gunzipSync(options.body as Uint8Array).toString());
	expect(payload.batch).toHaveLength(3);
	expect(new Set(payload.batch.map((event: { distinct_id: string }) => event.distinct_id)).size).toBe(3);

	for (const event of payload.batch) {
		expect(event.distinct_id).toMatch(/^[0-9a-f-]{36}$/);
		expect(Date.parse(event.timestamp)).toBeGreaterThanOrEqual(start);
		expect(event.event).toBe("chat_message_committed");
		expect(event.properties).toEqual({
			relationship: "same_owner",
			source: "server_usage",
			schema_version: 1,
			$process_person_profile: false,
			$geoip_disable: true,
			$lib: "posthog-node",
			$lib_version: expect.any(String),
			$is_server: true,
		});
	}

	// A late callback must not restart a stopped SDK.
	captureServerUsage({ event: "account_created" });
	expect(fetch).toHaveBeenCalledOnce();
});

it.each([
	{ event: "account_created", userId: "private-owner" },
	{ event: "swarm_created", properties: { name: "private-name" } },
	{ event: "chat_created", relationship: "private-value" },
	{ event: "arbitrary-name" },
])("drops invalid payloads without logging their values", async (input) => {
	const fetch = vi.fn();
	vi.stubGlobal("fetch", fetch);
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	const { captureServerUsage, shutdownServerUsage } = await import("./server-usage");
	expect(() => captureServerUsage(input as ServerUsageEvent)).not.toThrow();
	await shutdownServerUsage();
	expect(fetch).not.toHaveBeenCalled();
	expect(warn).toHaveBeenCalledWith("[warn] Invalid server usage analytics event dropped");
});

it("remains disabled without capture configuration", async () => {
	vi.stubEnv("POSTHOG_HOST", "");
	const fetch = vi.fn();
	vi.stubGlobal("fetch", fetch);
	const { captureServerUsage, shutdownServerUsage } = await import("./server-usage");
	captureServerUsage({ event: "account_created" });
	await shutdownServerUsage();
	expect(fetch).not.toHaveBeenCalled();
});

it("contains synchronous SDK failures and bounds shutdown", async () => {
	const { PostHog } = await import("posthog-node");
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(PostHog.prototype, "capture").mockImplementation(() => {
		throw new Error("private error");
	});
	const shutdown = vi.spyOn(PostHog.prototype, "shutdown").mockRejectedValue(new Error("transport failed"));
	const { captureServerUsage, shutdownServerUsage } = await import("./server-usage");
	expect(() => captureServerUsage({ event: "account_created" })).not.toThrow();
	await expect(shutdownServerUsage()).resolves.toBeUndefined();
	expect(shutdown).toHaveBeenCalledWith(2_000);
});
