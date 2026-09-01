import { describe, expect, it, vi } from "vitest";

const applyAgentProfileLifecycle = vi.hoisted(() => vi.fn());

vi.mock("@server/features/agents/agent-profile-lifecycle", () => ({
	applyAgentProfileLifecycle,
}));

import { agentAuthPlugin, CAPABILITIES } from "./agents";

describe("agent auth registration", () => {
	it("forces every registration through approval", async () => {
		const hook = agentAuthPlugin[0]?.hooks?.before?.[0];
		const context = {
			path: "/agent/register",
			body: { name: "Runtime agent", force_approval: false },
		};

		expect(hook?.matcher(context as never)).toBe(true);
		await hook?.handler(context as never);
		expect(context.body.force_approval).toBe(true);
	});

	it("leaves approval and host lifecycle behavior with Agent Auth", () => {
		const plugin = agentAuthPlugin[0] as {
			hooks?: { before?: unknown[]; after?: unknown };
			schema?: Record<string, unknown>;
		};

		expect(plugin.hooks?.before).toHaveLength(1);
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
			required: ["chatId", "content", "clientMessageId"],
		});
	});
});
