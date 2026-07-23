import type { AuthType } from "@server/features/auth/auth";
import { requireHumanSession } from "@server/features/auth/human-session";
import { Hono } from "hono";
import { describe, expect, test } from "vitest";

type Caller = {
	user: AuthType["user"];
	session: AuthType["session"];
	agentSession: AuthType["agentSession"];
};

function appFor(caller: Caller) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", caller.user);
			c.set("session", caller.session);
			c.set("agentSession", caller.agentSession);
			await next();
		})
		.use("*", requireHumanSession)
		.get("/", (c) => c.json({ userId: c.get("user")?.id }));
}

const human = {
	id: "human-1",
	name: "Human",
	email: "human@example.com",
	role: "user",
} as NonNullable<AuthType["user"]>;
const agent = { ...human, id: "agent-1", role: "agent" } as NonNullable<AuthType["user"]>;
const session = {
	id: "session-1",
	token: "token-1",
	userId: human.id,
	expiresAt: new Date("2099-01-01T00:00:00.000Z"),
	createdAt: new Date(),
	updatedAt: new Date(),
} as NonNullable<AuthType["session"]>;

describe("requireHumanSession", () => {
	test("allows a normal human account session", async () => {
		const res = await appFor({ user: human, session, agentSession: null }).request("/");
		expect(res.status).toBe(200);
	});

	test.each([
		["unauthenticated caller", { user: null, session: null, agentSession: null }, 401],
		["agent user session", { user: agent, session: { ...session, userId: agent.id }, agentSession: null }, 403],
		[
			"delegated runtime",
			{ user: agent, session: { ...session, id: "agent-auth:runtime-1", userId: agent.id }, agentSession: {} },
			403,
		],
		["API-key-backed session", { user: human, session: { ...session, id: "apikey:key-1" }, agentSession: null }, 403],
	] as const)("rejects a %s", async (_label, caller, status) => {
		const res = await appFor(caller as Caller).request("/");
		expect(res.status).toBe(status);
	});
});
