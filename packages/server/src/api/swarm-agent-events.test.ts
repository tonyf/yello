import type { AuthType } from "@server/features/auth/middleware";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({ revoked: false, allowed: true, ended: false, capability: true }));

vi.mock("@server/db", () => ({
	db: {
		query: {
			agentProfile: {
				findFirst: async ({ where }: { where: { agentAuthId: { eq: string } } }) => ({
					id: where.agentAuthId.eq.slice("runtime-".length),
					agentAuthId: where.agentAuthId.eq,
				}),
			},
		},
		transaction: async (callback: (tx: object) => unknown) =>
			callback({
				select: () => ({
					from: () => ({
						innerJoin() {
							return this;
						},
						where() {
							return this;
						},
						limit: async () => (state.revoked || !state.capability ? [] : [{ id: "agent" }]),
					}),
				}),
			}),
	},
}));

vi.mock("@server/features/auth", async () => import("@server/features/auth/middleware"));

vi.mock("@server/features/auth/auth", () => ({
	auth: {
		api: {
			getAgentSession: () => {
				throw new Error("Do not replay a single-use JWT");
			},
		},
	},
}));

vi.mock("@server/features/swarms/board", () => ({
	boardAccess: async () => {
		if (!state.allowed) throw new HTTPException(404);

		return { swarm: { status: state.ended ? "ended" : "active" } };
	},
	boardError: (status: 409) => {
		throw new HTTPException(status);
	},
}));

vi.mock("@server/infra/redis", () => ({ getRedisClient: () => null }));

vi.mock("@server/infra/logger", () => ({ logger: { warn: vi.fn() }, serializeError: () => ({}) }));

import { publishSwarmChange } from "@server/features/swarms/events";
import { resetRateLimitMemory } from "@server/infra/rate-limit";
import routes from "./swarm-board";

const swarmId = "30000000-0000-4000-8000-000000000001";

const lifetimes: AbortController[] = [];

function request(init?: RequestInit, userId = "owner", agentId = "agent") {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			const user = state.revoked ? null : { id: userId, name: "Owner", email: "owner@example.test" };
			c.set("user", user);
			c.set("agent", null);
			c.set(
				"agentSession",
				user
					? ({
							userId,
							user,
							agent: {
								id: `runtime-${agentId}`,
								capabilityGrants: state.capability ? [{ capability: "swarms:read", status: "active" }] : [],
							},
						} as AuthType["agentSession"])
					: null,
			);
			await next();
		})
		.route("/swarms", routes)
		.request(`/swarms/${swarmId}/notifications/events`, init);
}

async function connect() {
	const lifetime = new AbortController();
	lifetimes.push(lifetime);
	const response = await request({ signal: lifetime.signal });
	expect(response.status).toBe(200);
	const reader = response.body!.getReader();
	expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: ready");
	await vi.advanceTimersByTimeAsync(0);

	return reader;
}

beforeEach(() => {
	resetRateLimitMemory();
	Object.assign(state, { revoked: false, allowed: true, ended: false, capability: true });
	vi.useFakeTimers();
});

afterEach(async () => {
	for (const lifetime of lifetimes.splice(0)) lifetime.abort();
	await vi.advanceTimersByTimeAsync(0);
	expect(vi.getTimerCount()).toBe(0);
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

test("agent endpoint requires its read capability, active access, and an active swarm", async () => {
	state.capability = false;
	expect((await request()).status).toBe(403);
	state.capability = true;
	state.allowed = false;
	expect((await request()).status).toBe(404);
	state.allowed = true;
	state.ended = true;
	expect((await request()).status).toBe(409);
	state.ended = false;
	state.revoked = true;
	expect((await request()).status).toBe(401);
});

for (const change of ["removed", "ended", "revoked", "capability"] as const)
	test(`open streams suppress hints after ${change} and reconnect denies access`, async () => {
		const reader = await connect();

		if (change === "removed") state.allowed = false;

		if (change === "ended") state.ended = true;

		if (change === "revoked") state.revoked = true;

		if (change === "capability") state.capability = false;
		publishSwarmChange({
			userIds: [],
			agentRecipients: [{ userId: "owner", agentId: "agent" }],
			swarmId,
			kinds: ["notifications"],
		});
		const next = reader.read();
		await vi.advanceTimersByTimeAsync(100);
		expect(await next).toMatchObject({ done: true });
		expect((await request()).status).toBe({ removed: 404, ended: 409, revoked: 401, capability: 403 }[change]);
	});

test("idle heartbeats recheck access and fixed expiry forces fresh authentication", async () => {
	const reader = await connect();
	state.revoked = true;
	const next = reader.read();
	await vi.advanceTimersByTimeAsync(25_000);
	expect(await next).toMatchObject({ done: true });
	state.revoked = false;
	const replacement = await connect();

	const consume = (async () => {
		while (!(await replacement.read()).done) {
			/* drain heartbeat */
		}
	})();

	await vi.advanceTimersByTimeAsync(60_000);
	await consume;
});

test("event rate limits isolate each user and selected agent and reset after the window", async () => {
	vi.stubEnv("RATE_LIMIT_FORCE", "1");
	vi.stubEnv("RATE_LIMIT_SWARM_AGENT_EVENTS", "60");
	vi.setSystemTime(new Date("2026-09-12T00:00:00Z"));

	for (let i = 0; i < 60; i++) expect((await request({ method: "HEAD" })).status).toBe(200);

	const limited = await request({ method: "HEAD" });
	expect(limited.status).toBe(429);
	expect(limited.headers.get("Retry-After")).toBe("60");
	expect((await request({ method: "HEAD" }, "owner", "second-agent")).status).toBe(200);
	expect((await request({ method: "HEAD" }, "other-owner", "agent")).status).toBe(200);
	expect((await request({ method: "HEAD" })).status).toBe(429);
	await vi.advanceTimersByTimeAsync(60_000);
	expect((await request({ method: "HEAD" })).status).toBe(200);
});
