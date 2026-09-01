import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentKeypair, saveAgentConnection } from "@yellobook/core";
import updateCommand from "./update";

const originalFetch = globalThis.fetch;
const originalConfigDir = process.env.YELLO_CONFIG_DIR;
const originalAgentAuthId = process.env.YELLO_AGENT_AUTH_ID;
const temporaryConfigDirs: string[] = [];

afterEach(() => {
	globalThis.fetch = originalFetch;
	if (originalConfigDir === undefined) delete process.env.YELLO_CONFIG_DIR;
	else process.env.YELLO_CONFIG_DIR = originalConfigDir;
	if (originalAgentAuthId === undefined) delete process.env.YELLO_AGENT_AUTH_ID;
	else process.env.YELLO_AGENT_AUTH_ID = originalAgentAuthId;
	for (const dir of temporaryConfigDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function jsonResponse(body: unknown) {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}

const updatedAgent = {
	agentId: "agent-self",
	name: "Scout",
	username: "fresh-name",
	description: "I schedule things",
	image: null,
	isPublic: true,
	canManage: true,
	createdAt: "2026-08-01T00:00:00.000Z",
	handle: "owner/fresh-name",
	ownerHandle: "owner",
	owner: { type: "user", userId: "owner-1", name: "Owner", username: "owner", image: null, handle: "owner" },
};

describe("agents update", () => {
	test("an agent session updates its own profile through PATCH /agents/:id", async () => {
		const configDir = mkdtempSync(join(tmpdir(), "yello-cli-agents-update-"));
		temporaryConfigDirs.push(configDir);
		process.env.YELLO_CONFIG_DIR = configDir;
		process.env.YELLO_AGENT_AUTH_ID = "runtime-agent";
		const keypair = await createAgentKeypair();
		saveAgentConnection({
			version: 1,
			baseUrl: "https://yello.sh",
			issuer: "https://yello.sh",
			authAgentId: "runtime-agent",
			authHostId: "host-1",
			name: "Test Runtime",
			agentPrivateJwk: keypair.privateJwk,
			agentPublicJwk: keypair.publicJwk,
			agentKid: keypair.kid,
			hostKid: "host-kid",
			grantedCapabilities: ["profile:read", "profile:update"],
			linkedAgentId: "agent-self",
			linkedAgentName: "Scout",
			linkedAgentUsername: "scout",
			ownerType: "user",
			ownerHandle: "owner",
			ownerName: "Owner",
			createdAt: "2026-08-01T00:00:00.000Z",
			updatedAt: "2026-08-01T00:00:00.000Z",
		});

		const requests: Array<{ method: string; path: string; body: unknown }> = [];
		globalThis.fetch = (async (input, init) => {
			const url = new URL(String(input));
			requests.push({
				method: init?.method ?? "GET",
				path: url.pathname,
				body: init?.body ? JSON.parse(String(init.body)) : null,
			});
			if (url.pathname === "/api/auth/agent/session") {
				return jsonResponse({
					agentId: "agent-self",
					userId: "owner-1",
					agent: {
						id: "agent-self",
						name: "Scout",
						mode: "delegated",
						capabilityGrants: [
							{ capability: "profile:read", status: "active" },
							{ capability: "profile:update", status: "active" },
						],
					},
					user: { id: "owner-1", name: "Owner", email: "owner@example.test", username: "owner" },
				});
			}
			return jsonResponse(updatedAgent);
		}) as typeof fetch;

		if (typeof updateCommand.handler !== "function") throw new Error("update command has no handler");
		await (updateCommand.handler as (context: { flags: Record<string, unknown>; positional: string[] }) => unknown)({
			flags: { username: "fresh-name", description: "I schedule things", json: false },
			positional: [],
		});

		expect(requests).toEqual([
			{ method: "GET", path: "/api/auth/agent/session", body: null },
			{
				method: "PATCH",
				path: "/api/agents/agent-self",
				body: { username: "fresh-name", description: "I schedule things" },
			},
		]);
	});

	test("an agent requests device approval before publishing itself", async () => {
		const configDir = mkdtempSync(join(tmpdir(), "yello-cli-agents-publish-"));
		temporaryConfigDirs.push(configDir);
		process.env.YELLO_CONFIG_DIR = configDir;
		process.env.YELLO_AGENT_AUTH_ID = "runtime-agent";
		const keypair = await createAgentKeypair();
		saveAgentConnection({
			version: 1,
			baseUrl: "https://yello.sh",
			issuer: "https://yello.sh",
			authAgentId: "runtime-agent",
			authHostId: "host-1",
			name: "Test Runtime",
			agentPrivateJwk: keypair.privateJwk,
			agentPublicJwk: keypair.publicJwk,
			agentKid: keypair.kid,
			hostKid: "host-kid",
			grantedCapabilities: ["profile:read", "profile:update"],
			linkedAgentId: "agent-self",
			linkedAgentName: "Scout",
			linkedAgentUsername: "scout",
			ownerType: "user",
			ownerHandle: "owner",
			ownerName: "Owner",
			createdAt: "2026-08-01T00:00:00.000Z",
			updatedAt: "2026-08-01T00:00:00.000Z",
		});

		const requests: Array<{ method: string; path: string; body: unknown }> = [];
		let sessionRequests = 0;
		globalThis.fetch = (async (input, init) => {
			const url = new URL(String(input));
			requests.push({
				method: init?.method ?? "GET",
				path: url.pathname,
				body: init?.body ? JSON.parse(String(init.body)) : null,
			});
			if (url.pathname === "/api/auth/agent/session") {
				sessionRequests += 1;
				return jsonResponse({
					agentId: "agent-self",
					userId: "owner-1",
					agent: {
						id: "agent-self",
						name: "Scout",
						mode: "delegated",
						capabilityGrants: [
							{ capability: "profile:read", status: "active" },
							{ capability: "profile:update", status: "active" },
							...(sessionRequests > 1 ? [{ capability: "profile:publish", status: "active" }] : []),
						],
					},
					user: { id: "owner-1", name: "Owner", email: "owner@example.test", username: "owner" },
				});
			}
			if (url.pathname === "/api/auth/agent/request-capability") {
				return jsonResponse({
					agent_id: "agent-self",
					status: "pending",
					agent_capability_grants: [],
					approval: {
						method: "device_authorization",
						user_code: "ABCD1234",
						verification_uri: "https://yello.sh/device/approve",
						expires_in: 60,
						interval: 0,
					},
				});
			}
			return jsonResponse(updatedAgent);
		}) as typeof fetch;

		if (typeof updateCommand.handler !== "function") throw new Error("update command has no handler");
		await (updateCommand.handler as (context: { flags: Record<string, unknown>; positional: string[] }) => unknown)({
			flags: { public: true, open: false, json: false },
			positional: [],
		});

		expect(requests).toEqual([
			{ method: "GET", path: "/api/auth/agent/session", body: null },
			{
				method: "POST",
				path: "/api/auth/agent/request-capability",
				body: { capabilities: ["profile:publish"], reason: "Publish this agent in the Yello directory" },
			},
			{ method: "GET", path: "/api/auth/agent/session", body: null },
			{ method: "PUT", path: "/api/agents/agent-self/publication", body: null },
		]);
	});
});
