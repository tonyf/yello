import { describe, expect, test } from "vitest";
import {
	AgentLifecycleResponse,
	AgentSelfUpdateBody,
	EphemeralAgentCreateBody,
	PendingAgentApprovalParams,
	PendingAgentApprovalQuery,
	PersistentAgentBindBody,
	PersistentAgentCreateBody,
	PersistentAgentParams,
} from "./agents";

describe("persistent agent schemas", () => {
	test("normalizes an optional username and defaults visibility", () => {
		expect(
			PersistentAgentCreateBody.parse({
				name: "  Researcher  ",
				username: "  Research-Agent  ",
			}),
		).toEqual({
			name: "Researcher",
			username: "research-agent",
			visibility: "private",
		});
	});

	test("rejects unknown creation fields", () => {
		expect(() => PersistentAgentCreateBody.parse({ name: "Researcher", agentAuthId: crypto.randomUUID() })).toThrow();
	});

	test("normalizes self-updates and supports clearing the description", () => {
		expect(AgentSelfUpdateBody.parse({ name: "  Investigator  ", description: "  Checking logs  " })).toEqual({
			name: "Investigator",
			description: "Checking logs",
		});
		expect(AgentSelfUpdateBody.parse({ description: null })).toEqual({ description: null });
		expect(() => AgentSelfUpdateBody.parse({})).toThrow();
		expect(() => AgentSelfUpdateBody.parse({ name: " " })).toThrow();
	});

	test("accepts an Agent Auth device code, user code, and capabilities", () => {
		const deviceCode = crypto.randomUUID();
		expect(
			PersistentAgentBindBody.parse({
				deviceCode,
				userCode: "  ABCD-1234  ",
				owner: " Alice ",
				capabilities: ["  chats:read  ", "profile:read"],
			}),
		).toEqual({
			deviceCode,
			userCode: "ABCD-1234",
			owner: "alice",
			capabilities: ["chats:read", "profile:read"],
		});
	});

	test("rejects the old approval field and empty capabilities", () => {
		expect(() => PersistentAgentBindBody.parse({ approvalId: crypto.randomUUID(), userCode: "ABCD-1234" })).toThrow();
		expect(() =>
			PersistentAgentBindBody.parse({
				deviceCode: crypto.randomUUID(),
				userCode: "ABCD-1234",
			}),
		).toThrow();
		expect(() =>
			PersistentAgentBindBody.parse({
				deviceCode: crypto.randomUUID(),
				userCode: "ABCD-1234",
				capabilities: [],
			}),
		).toThrow();
		expect(() =>
			PersistentAgentBindBody.parse({
				deviceCode: crypto.randomUUID(),
				userCode: "ABCD-1234",
				capabilities: ["chats:reed"],
			}),
		).toThrow();
		expect(() =>
			PersistentAgentBindBody.parse({
				deviceCode: crypto.randomUUID(),
				userCode: "ABCD-1234",
				capabilities: ["chats:read", "chats:read"],
			}),
		).toThrow();
		expect(() =>
			PersistentAgentBindBody.parse({
				deviceCode: crypto.randomUUID(),
				userCode: "ABCD-1234",
				capabilities: ["  "],
			}),
		).toThrow();
	});

	test("normalizes ephemeral creation and defaults visibility", () => {
		const agentId = crypto.randomUUID();
		expect(
			EphemeralAgentCreateBody.parse({
				agentId,
				userCode: "  ABCD-1234  ",
			}),
		).toEqual({
			agentId,
			userCode: "ABCD-1234",
			isPublic: false,
		});
	});

	test("rejects caller-selected ephemeral usernames", () => {
		expect(() =>
			EphemeralAgentCreateBody.parse({
				agentId: crypto.randomUUID(),
				userCode: "ABCD-1234",
				username: "persistent-looking-name",
			}),
		).toThrow();
	});

	test("validates the pending approval lookup", () => {
		const agentId = crypto.randomUUID();
		expect(PendingAgentApprovalParams.parse({ agentId })).toEqual({ agentId });
		expect(PendingAgentApprovalQuery.parse({ code: "  ABCD-1234  " })).toEqual({ code: "ABCD-1234" });
		expect(() => PendingAgentApprovalParams.parse({ agentId: "not-a-uuid" })).toThrow();
	});

	test("validates persistent agent parameters", () => {
		const agentId = crypto.randomUUID();
		expect(PersistentAgentParams.parse({ agentId })).toEqual({ agentId });
		expect(PersistentAgentParams.parse({ agentId: "research-agent" })).toEqual({ agentId: "research-agent" });
		expect(() => PersistentAgentParams.parse({ agentId: "not a profile" })).toThrow();
	});

	test.each(["persistent", "ephemeral"] as const)("accepts the %s lifecycle response", (kind) => {
		const response = {
			id: crypto.randomUUID(),
			kind,
			name: "Researcher",
			username: "research-agent",
			description: null,
			image: null,
			visibility: "private",
			userId: crypto.randomUUID(),
			organizationId: null,
			agentAuthId: kind === "ephemeral" ? crypto.randomUUID() : null,
			createdAt: "2026-08-26T12:00:00.000Z",
			updatedAt: "2026-08-26T12:00:00.000Z",
		};

		expect(AgentLifecycleResponse.parse(response)).toEqual(response);
	});

	test("rejects unknown lifecycle fields and Date objects", () => {
		const response = {
			id: crypto.randomUUID(),
			kind: "persistent",
			name: "Researcher",
			username: "research-agent",
			description: null,
			image: null,
			visibility: "private",
			userId: crypto.randomUUID(),
			organizationId: null,
			agentAuthId: null,
			createdAt: "2026-08-26T12:00:00.000Z",
			updatedAt: "2026-08-26T12:00:00.000Z",
		};

		expect(() => AgentLifecycleResponse.parse({ ...response, unexpected: true })).toThrow();
		expect(() => AgentLifecycleResponse.parse({ ...response, createdAt: new Date() })).toThrow();
	});
});
