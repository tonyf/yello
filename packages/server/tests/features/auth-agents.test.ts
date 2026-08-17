import { describe, expect, test, vi } from "vitest";

process.env.DATABASE_URL ??= "postgresql://yello:yello@127.0.0.1:1/yello";

vi.mock("@server/db", () => ({ db: {} }));

const { agentAuthPlugin, yelloAgentFieldsPlugin } = await import("../../src/features/auth/agents");

describe("agent auth registration", () => {
	test("allows a new CLI host only through delegated device approval", () => {
		expect(agentAuthPlugin.options).toMatchObject({
			allowDynamicHostRegistration: true,
			defaultHostCapabilities: [],
			freshSessionWindow: 0,
			modes: ["delegated"],
			approvalMethods: ["device_authorization"],
		});
	});

	test("mints the required agent username during plugin registration", () => {
		const defaultValue = yelloAgentFieldsPlugin.schema.agent.fields.username.defaultValue;
		expect(typeof defaultValue).toBe("function");
		if (typeof defaultValue !== "function") throw new Error("agent username default is not callable");
		expect(defaultValue()).toMatch(/^[a-z]+-\d{2,4}$/);
	});

	test("defaults new Agent Auth registrations to private ephemeral agents", () => {
		const fields = yelloAgentFieldsPlugin.schema.agent.fields;
		expect(fields.kind).toMatchObject({ defaultValue: "ephemeral", input: false, required: true });
		expect(fields.isPublic).toMatchObject({ defaultValue: false, input: false, required: true });
	});
});
