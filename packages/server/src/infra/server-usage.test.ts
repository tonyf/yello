import { gunzipSync } from "node:zlib";
import type { ServerUsageActor, ServerUsageEvent } from "@server/protocol/server-usage";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const userId = "10000000-0000-4000-8000-000000000001";

const agentId = "20000000-0000-4000-8000-000000000001";

const actor = { userId };

beforeEach(() => {
	vi.resetModules();
	vi.stubEnv("POSTHOG_API_KEY", "phc_test");
	vi.stubEnv("POSTHOG_HOST", "https://analytics.example.test");
	vi.stubEnv("POSTHOG_API_HOST", "https://analytics.example.test");
	vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "test_private");
	vi.stubEnv("POSTHOG_PROJECT_ID", "123");
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it("uses the owner identity for human and agent actions through the real SDK and drains on shutdown", async () => {
	const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
	vi.stubGlobal("fetch", fetch);
	const { captureServerUsage, shutdownServerUsage } = await import("./server-usage");
	const start = Date.now();

	const actors: ServerUsageActor[] = [
		actor,
		{ userId, agentId },
		{ userId, agentId: "20000000-0000-4000-8000-000000000002" },
		actor,
	];

	for (const identity of actors)
		captureServerUsage({ event: "chat_message_committed", relationship: "same_owner" }, identity);
	// Capture queues synchronously without waiting on a provider.
	expect(fetch).not.toHaveBeenCalled();
	await shutdownServerUsage();
	expect(fetch).toHaveBeenCalledOnce();
	const [url, options] = fetch.mock.calls[0] as unknown as [string, RequestInit];
	expect(url).toBe("https://analytics.example.test/batch/");
	const payload = JSON.parse(gunzipSync(options.body as Uint8Array).toString());
	expect(payload.batch).toHaveLength(4);
	expect(payload.batch.map((event: { distinct_id: string }) => event.distinct_id)).toEqual([
		userId,
		userId,
		userId,
		userId,
	]);

	for (const [index, event] of payload.batch.entries()) {
		const agent = Boolean(actors[index]?.agentId);
		const actorType = agent ? "agent" : "human";
		expect(Date.parse(event.timestamp)).toBeGreaterThanOrEqual(start);
		expect(event.event).toBe("chat_message_committed");
		expect(event.properties).toEqual({
			relationship: "same_owner",
			source: "server_usage",
			schema_version: 3,
			actor_type: actorType,
			user_id: userId,
			...(agent ? { agent_id: actors[index]?.agentId } : {}),
			$set: { owner_user_id: userId },
			$process_person_profile: true,
			$geoip_disable: true,
			$lib: "posthog-node",
			$lib_version: expect.any(String),
			$is_server: true,
		});
	}

	// A late callback must not restart a stopped SDK.
	captureServerUsage({ event: "account_created" }, actor);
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
	expect(() => captureServerUsage(input as ServerUsageEvent, actor)).not.toThrow();
	await shutdownServerUsage();
	expect(fetch).not.toHaveBeenCalled();
	expect(warn).toHaveBeenCalledWith("[warn] Invalid server usage analytics event dropped");
});

it.each(["POSTHOG_HOST", "POSTHOG_PERSONAL_API_KEY"])("remains disabled without %s", async (variable) => {
	vi.stubEnv(variable, "");
	const fetch = vi.fn();
	vi.stubGlobal("fetch", fetch);
	const { captureServerUsage, shutdownServerUsage } = await import("./server-usage");
	captureServerUsage({ event: "account_created" }, actor);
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
	expect(() => captureServerUsage({ event: "account_created" }, actor)).not.toThrow();
	await expect(shutdownServerUsage()).resolves.toBeUndefined();
	expect(shutdown).toHaveBeenCalledWith(2_000);
});

it.each([
	{ userId: "person@example.test" },
	{ userId, agentId: "private-agent-name" },
	{ userId, email: "person@example.test" },
])("drops untrusted actor fields without logging their values", async (identity) => {
	const fetch = vi.fn();
	vi.stubGlobal("fetch", fetch);
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	const { captureServerUsage, shutdownServerUsage } = await import("./server-usage");
	captureServerUsage({ event: "account_created" }, identity as ServerUsageActor);
	await shutdownServerUsage();
	expect(fetch).not.toHaveBeenCalled();
	expect(warn).toHaveBeenCalledWith("[warn] Invalid server usage analytics event dropped");
});

it("identifies stable users with only allowlisted properties and refreshes cleared usernames", async () => {
	const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
	vi.stubGlobal("fetch", fetch);
	const { identifyServerUser, shutdownServerUsage } = await import("./server-usage");

	const person = {
		id: userId,
		email: "person@example.test",
		name: "Person",
		username: "person",
		bio: "private biography",
		image: "private URL",
	};

	identifyServerUser(person);
	identifyServerUser({ ...person, name: "Updated", username: null });
	await shutdownServerUsage();

	const payload = JSON.parse(
		gunzipSync((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as Uint8Array).toString(),
	);

	expect(payload.batch).toHaveLength(2);

	for (const [index, event] of payload.batch.entries()) {
		expect(event.event).toBe("$identify");
		expect(event.distinct_id).toBe(userId);
		expect(event.properties.$geoip_disable).toBe(true);
		expect(event.properties.$set).toEqual({
			email: person.email,
			name: index ? "Updated" : "Person",
			username: index ? null : "person",
			owner_user_id: userId,
			actor_type: "human",
		});
		expect(event.properties.$anon_distinct_id).toBeUndefined();
	}

	identifyServerUser(person);
	expect(fetch).toHaveBeenCalledOnce();
});
