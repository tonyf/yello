import { describe, expect, test } from "vitest";
import { deviceAuthScopeFromSelection, formatDeviceAgentLabel } from "./device-auth";

describe("device authorization helpers", () => {
	test("formats owner-qualified agent labels", () => {
		expect(
			formatDeviceAgentLabel({
				userId: "agent-1",
				name: "Ops Bot",
				username: "ops",
				owner: { type: "organization", name: "Acme" },
				ownerHandle: "acme",
			}),
		).toBe("Ops Bot (acme/ops) · Acme");
	});

	test("keeps labels useful when owner resolution is unavailable", () => {
		expect(
			formatDeviceAgentLabel({
				userId: "agent-2",
				name: "Local Bot",
				username: "local",
				owner: null,
				ownerHandle: null,
			}),
		).toBe("Local Bot (local)");
	});

	test("projects the selected identity into the approval contract", () => {
		expect(deviceAuthScopeFromSelection("user")).toEqual({ type: "user" });
		expect(deviceAuthScopeFromSelection("agent:agent-1")).toEqual({ type: "agent", userId: "agent-1" });
	});
});
