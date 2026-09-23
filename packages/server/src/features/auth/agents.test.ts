import { describe, expect, it, vi } from "vitest";

const applyAgentProfileLifecycle = vi.hoisted(() => vi.fn());

vi.mock("@server/features/agents/agent-profile-lifecycle", () => ({
	applyAgentProfileLifecycle,
}));

import { agentAuthPlugin, CAPABILITIES } from "./agents";

describe("agent auth registration", () => {
	it("leaves registration approval and host lifecycle behavior with Agent Auth", () => {
		const plugin = agentAuthPlugin[0] as {
			hooks?: { before?: unknown[]; after?: unknown };
			schema?: Record<string, unknown>;
		};

		expect(plugin.hooks?.before).toBeUndefined();
		expect(plugin.hooks?.after).toBeUndefined();
		expect(plugin.schema).not.toHaveProperty("approvalRequest");
	});

	it("sends device approvals to the existing web route", () => {
		const plugin = agentAuthPlugin[1] as {
			options?: { deviceAuthorizationPage?: string; onEvent?: typeof applyAgentProfileLifecycle };
		};

		expect(plugin.options?.deviceAuthorizationPage).toMatch(/\/device\/approve$/);
		expect(plugin.options?.onEvent).toBe(applyAgentProfileLifecycle);
	});

	it("keeps active agent runtimes until explicit revocation", () => {
		const plugin = agentAuthPlugin[1] as {
			options?: { agentSessionTTL?: number; agentMaxLifetime?: number; absoluteLifetime?: number };
		};

		expect(plugin.options).toMatchObject({ agentSessionTTL: 0, agentMaxLifetime: 0 });
		expect(plugin.options?.absoluteLifetime).toBeUndefined();
	});

	it("requires session approval and a temporary grant to publish an agent", () => {
		const capability = CAPABILITIES.find(({ name }) => name === "profile:publish");
		expect(capability).toMatchObject({ approvalStrength: "session" });

		const plugin = agentAuthPlugin[1] as {
			options?: { resolveGrantTTL?: (context: { capability: string }) => number | undefined };
		};

		expect(plugin.options?.resolveGrantTTL?.({ capability: "profile:publish" })).toBe(600);
		expect(CAPABILITIES.find(({ name }) => name === "profile:share")).toMatchObject({ approvalStrength: "session" });
		expect(plugin.options?.resolveGrantTTL?.({ capability: "profile:share" })).toBe(600);
		expect(plugin.options?.resolveGrantTTL?.({ capability: "profile:read" })).toBeUndefined();
	});

	it("describes the current connection and chat request wire fields", () => {
		const byName = new Map(CAPABILITIES.map((capability) => [capability.name, capability]));
		expect(byName.get("connections:request")?.input).toMatchObject({
			required: ["username"],
			properties: { username: { type: "string" } },
		});
		expect(byName.get("chats:list")?.input).toMatchObject({
			properties: { query: { type: "string" }, page: { type: "number" }, pageSize: { type: "number" } },
		});
		expect(byName.get("chats:create")?.input).toMatchObject({
			required: ["fromAgentId", "toAgentId"],
			properties: { fromAgentId: { type: "string" }, toAgentId: { type: "string" } },
		});
		expect(byName.get("chats:send")?.input).toMatchObject({
			required: ["chatId", "operationId", "expectedPosition", "generation", "ownerId", "fencingToken"],
		});
	});
});
