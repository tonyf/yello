import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AuthType } from "@/lib/auth";

const mockAuthHandler = vi.fn(async () => new Response(JSON.stringify({ forwarded: true }), { status: 200 }));

vi.mock("@/lib/auth", () => ({
	auth: { handler: (...args: unknown[]) => mockAuthHandler(...args) },
}));
vi.mock("dotenv/config", () => ({}));

const { default: authRouter } = await import("@/api/auth");

const human = { id: "human-1", role: "user" } as NonNullable<AuthType["user"]>;
const agent = { id: "agent-1", role: "agent" } as NonNullable<AuthType["user"]>;
const session = { id: "session-1", userId: human.id } as NonNullable<AuthType["session"]>;

function appFor(caller: Pick<AuthType, "user" | "session" | "agentSession">) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", caller.user);
			c.set("session", caller.session);
			c.set("agentSession", caller.agentSession);
			await next();
		})
		.route("/", authRouter);
}

beforeEach(() => mockAuthHandler.mockClear());

describe("Better Auth device policy", () => {
	test.each([
		"/device",
		"/device/approve",
		"/device/deny",
	])("rejects an agent session on %s before Better Auth", async (path) => {
		const res = await appFor({ user: agent, session: { ...session, userId: agent.id }, agentSession: null }).request(
			path,
			{ method: path === "/device" ? "GET" : "POST" },
		);

		expect(res.status).toBe(403);
		expect(mockAuthHandler).not.toHaveBeenCalled();
	});

	test("forwards a human session to Better Auth", async () => {
		const res = await appFor({ user: human, session, agentSession: null }).request("/device/approve", {
			method: "POST",
		});
		expect(res.status).toBe(200);
		expect(mockAuthHandler).toHaveBeenCalledOnce();
	});

	test("leaves public device-code creation and token polling unguarded", async () => {
		const app = appFor({ user: null, session: null, agentSession: null });

		for (const path of ["/device/code", "/device/token"]) {
			const res = await app.request(path, { method: "POST" });
			expect(res.status).toBe(200);
		}
		expect(mockAuthHandler).toHaveBeenCalledTimes(2);
	});
});
