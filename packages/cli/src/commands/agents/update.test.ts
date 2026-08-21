import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentKeypair, saveAgentConnection } from "@yellobook/core";
import { runCommand } from "../test-support";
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

		await runCommand(updateCommand, ["--username", "fresh-name", "--description", "I schedule things"]);

		expect(requests).toEqual([
			{ method: "GET", path: "/api/auth/agent/session", body: null },
			{
				method: "PATCH",
				path: "/api/agents/agent-self",
				body: { username: "fresh-name", description: "I schedule things" },
			},
		]);
	});

	// bunli's `--public false` took a value; gunshi booleans never do, so the
	// private direction must arrive through the negated form.
	test("visibility flips both ways: --public and --no-public", async () => {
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

		const patches: unknown[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = new URL(String(input));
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
			if (init?.method === "PATCH") patches.push(JSON.parse(String(init.body)));
			return jsonResponse(updatedAgent);
		}) as typeof fetch;

		await runCommand(updateCommand, ["--public"]);
		await runCommand(updateCommand, ["--no-public"]);

		expect(patches).toEqual([{ isPublic: true }, { isPublic: false }]);
	});
});
