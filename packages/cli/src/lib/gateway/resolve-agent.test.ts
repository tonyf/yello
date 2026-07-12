import { describe, expect, test } from "bun:test";
import type { AgentAuthConnection } from "@yellobook/core";
import { getMissingGatewayCapabilities, matchAgentConnections, selectAgentConnection } from "./resolve-agent";

function connection(overrides: Partial<AgentAuthConnection>): AgentAuthConnection {
	return {
		version: 1,
		baseUrl: "http://localhost:3000",
		issuer: "http://localhost:3000",
		authAgentId: "auth-1",
		authHostId: "host-1",
		name: "Support Bot",
		agentPrivateJwk: {},
		agentPublicJwk: {},
		agentKid: "agent-kid",
		hostKid: "host-kid",
		grantedCapabilities: ["chats:list", "chats:read", "chats:send", "data:request"],
		linkedYelloAgentUserId: "user-1",
		createdAt: "2026-07-02T00:00:00.000Z",
		updatedAt: "2026-07-02T00:00:00.000Z",
		...overrides,
	};
}

describe("agent connection matching", () => {
	const connections = [
		connection({ authAgentId: "auth-1", linkedYelloAgentUserId: "user-1", name: "Support Bot" }),
		connection({ authAgentId: "auth-2", linkedYelloAgentUserId: "user-2", name: "Ops Bot" }),
	];

	test("matches by auth agent id, linked user id, and case-insensitive name", () => {
		expect(matchAgentConnections(connections, "auth-2").map((match) => match.authAgentId)).toEqual(["auth-2"]);
		expect(matchAgentConnections(connections, "user-1").map((match) => match.authAgentId)).toEqual(["auth-1"]);
		expect(matchAgentConnections(connections, " support bot ").map((match) => match.authAgentId)).toEqual(["auth-1"]);
	});

	test("selects one connection and reports ambiguous matches", () => {
		expect(selectAgentConnection(connections, "Ops Bot")?.authAgentId).toBe("auth-2");
		expect(() =>
			selectAgentConnection([...connections, connection({ authAgentId: "auth-3" })], "Support Bot"),
		).toThrow("Multiple agent credentials");
		expect(() => selectAgentConnection(connections, "missing")).toThrow("No agent credentials found");
	});

	test("detects missing gateway capabilities", () => {
		expect(getMissingGatewayCapabilities(connection({ grantedCapabilities: ["chats:list"] }))).toEqual([
			"chats:read",
			"chats:send",
			"data:request",
		]);
	});

	test("run mode requires data:request so reply redaction cannot silently fail open", () => {
		expect(
			getMissingGatewayCapabilities(connection({ grantedCapabilities: ["chats:list", "chats:read", "chats:send"] })),
		).toEqual(["data:request"]);
		expect(getMissingGatewayCapabilities(connection({}))).toEqual([]);
	});

	test("control mode accepts legacy grants so old gateways can still be stopped", () => {
		const legacy = connection({ grantedCapabilities: ["chats:list", "chats:read", "chats:send"] });
		expect(getMissingGatewayCapabilities(legacy, "control")).toEqual([]);
		expect(getMissingGatewayCapabilities(connection({ grantedCapabilities: ["chats:list"] }), "control")).toEqual([
			"chats:read",
			"chats:send",
		]);
	});
});
