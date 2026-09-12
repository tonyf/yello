import type { AuthType } from "@server/features/auth/middleware";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("@server/db", () => ({ db: { query: { agentProfile: { findFirst: async () => ({ id: "agent" }) } } } }));

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({ auth: {} }));

vi.mock("@server/infra/redis", () => ({ getRedisClient: () => null }));

import { publishSwarmChange } from "@server/features/swarms/events";
import routes from "./swarm-events";

const lifetimes: AbortController[] = [];

const swarmId = "30000000-0000-4000-8000-000000000001";

function request(userId: string | null, init?: RequestInit, agent = false) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			const user = userId ? { id: userId, name: "Owner", email: "owner@example.test" } : null;
			c.set("user", user);
			c.set("agent", null);
			c.set("agentSession", agent ? ({ userId, user, agent: { id: "runtime" } } as AuthType["agentSession"]) : null);
			await next();
		})
		.route("/swarm-events", routes)
		.request("/swarm-events", init);
}

async function connect(userId = "owner") {
	const lifetime = new AbortController();
	lifetimes.push(lifetime);
	const response = await request(userId, { signal: lifetime.signal });
	expect(response.status).toBe(200);
	expect(response.headers.get("content-type")).toContain("text/event-stream");
	const reader = response.body!.getReader();
	expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: ready");
	await vi.advanceTimersByTimeAsync(0);

	return { lifetime, reader };
}

beforeEach(() => vi.useFakeTimers());

afterEach(async () => {
	for (const lifetime of lifetimes.splice(0)) lifetime.abort();
	await vi.advanceTimersByTimeAsync(0);
	expect(vi.getTimerCount()).toBe(0);
	vi.useRealTimers();
});

test("only authenticated humans subscribe; HEAD and pre-aborted requests allocate no stream timers", async () => {
	expect((await request(null)).status).toBe(401);
	expect((await request("owner", undefined, true)).status).toBe(401);
	expect((await request("owner", { method: "HEAD" })).body).toBeNull();
	await request("owner", { signal: AbortSignal.abort() });
	expect(vi.getTimerCount()).toBe(0);
});

test("two authorized clients receive shared activity while an invite recipient receives only invitation hints", async () => {
	const a = await connect();
	const b = await connect();
	const recipient = await connect("recipient");
	publishSwarmChange({ userIds: ["owner"], swarmId, kinds: ["board", "notifications"] });
	publishSwarmChange({ userIds: ["recipient"], kinds: ["invitations"] });
	const reads = [a.reader.read(), b.reader.read(), recipient.reader.read()];
	await vi.advanceTimersByTimeAsync(100);
	const [first, second, invite] = (await Promise.all(reads)).map((result) => new TextDecoder().decode(result.value));
	expect(first).toBe(second);
	expect(first).toContain('"board","notifications"');
	expect(invite).toContain('"invitations"');
	expect(invite).not.toContain(swarmId);
});

test.each(["request", "reader", "expiry"])(
	"%s cancellation terminates the connection and reconnect repeats authorization",
	async (how) => {
		const { lifetime, reader } = await connect();

		if (how === "request") lifetime.abort();
		else if (how === "reader") await reader.cancel();
		else {
			// Consume heartbeats so the connection reaches its fixed expiry rather than the write timeout.
			const consume = (async () => {
				while (!(await reader.read()).done) {
					/* drain */
				}
			})();

			await vi.advanceTimersByTimeAsync(60_000);
			await consume;
		}

		await vi.advanceTimersByTimeAsync(0);
		expect(await reader.read()).toMatchObject({ done: true });
		expect((await request(null)).status).toBe(401);
	},
);

test("a blocked reader is canceled within the 15 second write deadline", async () => {
	const { reader } = await connect();

	for (let i = 0; i < 5; i++) {
		publishSwarmChange({ userIds: ["owner"], swarmId, kinds: ["board"] });
		await vi.advanceTimersByTimeAsync(100);
	}

	await vi.advanceTimersByTimeAsync(15_100);
	let buffered = 0;

	while (!(await reader.read()).done) buffered++;
	expect(buffered).toBeLessThanOrEqual(2);
});
