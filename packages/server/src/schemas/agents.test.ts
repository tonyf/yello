import { describe, expect, test } from "vitest";
import {
	AgentLifecycleResponse,
	AgentSelfUpdateBody,
	EphemeralAgentCreateBody,
	EphemeralAgentBootstrapBody,
	OwnedAgentDeleteResponse,
	OwnedAgentParams,
	OwnedAgentUpdateBody,
	PendingAgentApprovalParams,
	PendingAgentApprovalQuery,
	PersistentAgentBindBody,
	PersistentAgentCreateBody,
	PersistentAgentParams,
} from "./agents";
import { OwnedAgent, PublicAgentProfile } from "./profiles";

describe("owned agent schemas", () => {
	test("bootstrap defaults to private and accepts sharing without permitting a kind change", () => {
		const agentId = crypto.randomUUID();
		expect(EphemeralAgentBootstrapBody.parse({ agentId })).toEqual({ agentId, visibility: "private" });
		expect(EphemeralAgentBootstrapBody.parse({ agentId, visibility: "public", organizationId: null })).toEqual({
			agentId,
			visibility: "public",
			organizationId: null,
		});
		expect(
			EphemeralAgentBootstrapBody.safeParse({ agentId, visibility: "organization", organizationId: "unknown" })
				.success,
		).toBe(false);
		expect(EphemeralAgentBootstrapBody.safeParse({ agentId, kind: "persistent" }).success).toBe(false);
	});
	test("accepts only UUID profile targets", () => {
		const agentId = crypto.randomUUID();
		expect(OwnedAgentParams.parse({ agentId })).toEqual({ agentId });
		expect(OwnedAgentParams.safeParse({ agentId: "researcher" }).success).toBe(false);
	});
	test("normalizes only provided fields and preserves explicit nulls", () => {
		expect(
			OwnedAgentUpdateBody.parse({
				name: " Renamed ",
				username: " New-Name ",
				description: null,
				organizationId: null,
			}),
		).toEqual({ name: "Renamed", username: "new-name", description: null, organizationId: null });
		expect(OwnedAgentUpdateBody.parse({ visibility: "public" })).toEqual({ visibility: "public" });
	});
	test.each([
		{},
		{ name: "" },
		{ kind: "temporary" },
		{ visibility: "everyone" },
		{ userId: crypto.randomUUID() },
		{ agentAuthId: null },
	])("rejects invalid owner updates %j", (body) => {
		expect(OwnedAgentUpdateBody.safeParse(body).success).toBe(false);
	});
	test("requires deleted chat IDs in the delete response", () => {
		const response = { deleted: true, agentId: crypto.randomUUID(), deletedChatIds: [crypto.randomUUID()] };
		expect(OwnedAgentDeleteResponse.parse(response)).toEqual(response);
		expect(OwnedAgentDeleteResponse.safeParse({ deleted: true, agentId: response.agentId }).success).toBe(false);
	});
	test("requires liveness only in the owner projection", () => {
		const profile = {
			agentId: crypto.randomUUID(),
			name: "Agent",
			username: "agent",
			description: null,
			image: null,
			kind: "persistent",
			lastActiveAt: null,
			visibility: "private",
			organizationId: null,
		};

		expect(PublicAgentProfile.safeParse(profile).success).toBe(true);
		expect(OwnedAgent.safeParse(profile).success).toBe(false);
		expect(OwnedAgent.parse({ ...profile, hasActiveRuntime: false }).hasActiveRuntime).toBe(false);
		expect(PublicAgentProfile.parse({ ...profile, hasActiveRuntime: true })).not.toHaveProperty("hasActiveRuntime");
	});
});

describe("persistent agent schemas", () => {
	test("normalizes a username and defaults visibility", () => {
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

	test("requires usernames for persistent and ephemeral agents", () => {
		expect(() => PersistentAgentCreateBody.parse({ name: "Researcher" })).toThrow();
		expect(() =>
			EphemeralAgentCreateBody.parse({
				agentId: crypto.randomUUID(),
				userCode: "ABCD-1234",
			}),
		).toThrow();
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
				capabilities: ["  chats:read  ", "profile:read"],
			}),
		).toEqual({
			deviceCode,
			userCode: "ABCD-1234",
			capabilities: ["chats:read", "profile:read"],
		});
	});

	test("rejects the old approval field and empty capabilities", () => {
		expect(() => PersistentAgentBindBody.parse({ approvalId: crypto.randomUUID(), userCode: "ABCD-1234" })).toThrow();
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
				username: "  Session-Agent  ",
			}),
		).toEqual({
			agentId,
			userCode: "ABCD-1234",
			username: "session-agent",
			isPublic: false,
		});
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
