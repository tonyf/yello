import type { AgentAuthType } from "@server/features/auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findFirst: vi.fn(), getAgentSession: vi.fn() }));
vi.mock("@server/db", () => ({ db: { query: { agentAuth: { findFirst: mocks.findFirst } } } }));
vi.mock("@server/features/auth", () => ({ auth: { api: { getAgentSession: mocks.getAgentSession } } }));
vi.mock("@server/features/auth/auth", () => ({ auth: { api: { getAgentSession: mocks.getAgentSession } } }));

import { createEventAuthorization } from "./authorization";

const now = new Date("2026-09-06T12:00:00Z");
const seconds = now.getTime() / 1000;
const jwt = (iat = seconds, exp = seconds + 60) =>
	`Bearer verified.${Buffer.from(JSON.stringify({ iat, exp })).toString("base64url")}.signature`;
const grant = (capability: string) => ({ capability, status: "active", expiresAt: null });
const session = {
	userId: "owner",
	agent: { id: "runtime", capabilityGrants: [{ ...grant("chats:read"), constraints: { chatId: "allowed-chat" } }] },
} as unknown as AgentAuthType["agentSession"];
const activeAgent = () => ({
	id: "runtime",
	status: "active",
	publicKey: "key",
	userId: "owner",
	hostId: "host",
	expiresAt: null,
	agentHost: { status: "active", expiresAt: null },
	agentCapabilityGrants: [grant("chats:read")],
});

beforeEach(() => {
	vi.resetAllMocks();
	vi.useFakeTimers();
	vi.setSystemTime(now);
	mocks.findFirst.mockResolvedValue(activeAgent());
	mocks.getAgentSession.mockRejectedValue(new Error("JWT already consumed"));
});
afterEach(() => vi.useRealTimers());

describe("event stream authorization after initial JWT verification", () => {
	it("rechecks database authorization repeatedly without consuming the JWT again", async () => {
		const revalidate = await createEventAuthorization(session, jwt());
		await expect(revalidate()).resolves.toEqual(session);
		vi.setSystemTime(now.getTime() + 10_000);
		await expect(revalidate()).resolves.toEqual(session);
		expect(mocks.getAgentSession).not.toHaveBeenCalled();
		expect(mocks.findFirst).toHaveBeenCalledTimes(3);
		expect(mocks.findFirst).toHaveBeenLastCalledWith({
			where: { id: { eq: "runtime" } },
			with: { agentHost: true, agentCapabilityGrants: true },
		});
	});

	it.each(["revoked", "expired", "removed"])("removes a %s capability on the next stream read", async (state) => {
		const revalidate = await createEventAuthorization(session, jwt());
		expect((await revalidate()).agent.capabilityGrants).toHaveLength(1);
		const current = activeAgent();
		mocks.findFirst.mockResolvedValue({
			...current,
			agentCapabilityGrants:
				state === "removed"
					? []
					: [
							{
								...grant("chats:read"),
								status: state === "revoked" ? "revoked" : "active",
								expiresAt: state === "expired" ? now : null,
							},
						],
		});
		expect((await revalidate()).agent.capabilityGrants).toEqual([]);
	});

	it("does not add newly granted capabilities or widen the original grant constraints", async () => {
		const revalidate = await createEventAuthorization(session, jwt());
		mocks.findFirst.mockResolvedValue({
			...activeAgent(),
			agentCapabilityGrants: [grant("chats:read"), grant("chats:send")],
		});
		expect((await revalidate()).agent.capabilityGrants).toEqual(session.agent.capabilityGrants);
	});

	it.each([
		["agent revoked", { status: "revoked" }],
		["agent expired", { expiresAt: now }],
		["key changed", { publicKey: "replacement" }],
		["owner changed", { userId: "other" }],
		["host changed", { hostId: "other" }],
		["host revoked", { agentHost: { status: "revoked", expiresAt: null } }],
		["host expired", { agentHost: { status: "active", expiresAt: now } }],
		["host removed", { agentHost: null }],
	])("rejects the next read when %s", async (_label, change) => {
		const revalidate = await createEventAuthorization(session, jwt());
		mocks.findFirst.mockResolvedValue({ ...activeAgent(), ...change });
		await expect(revalidate()).rejects.toMatchObject({ status: 401 });
	});

	it.each([
		["JWT expiry", seconds, seconds + 10, 10_000],
		["60-second maximum age", seconds, seconds + 600, 60_000],
	])("rejects at %s even while database authorization remains active", async (_label, iat, exp, elapsed) => {
		const revalidate = await createEventAuthorization(session, jwt(iat, exp));
		vi.setSystemTime(now.getTime() + elapsed - 1);
		await expect(revalidate()).resolves.toEqual(session);
		vi.setSystemTime(now.getTime() + elapsed);
		await expect(revalidate()).rejects.toMatchObject({ status: 401 });
	});
});
