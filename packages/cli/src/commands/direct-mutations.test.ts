import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import createChatCommand from "./chats/create";
import { defineContactRequestAction } from "./contact-requests/action";
import listContactsCommand from "./contacts/list";
import removeContactCommand from "./contacts/remove";

const originalFetch = globalThis.fetch;
const originalConfigDir = process.env.YELLO_CONFIG_DIR;
const originalApiKey = process.env.YELLO_API_KEY;
const originalAgentUserId = process.env.YELLO_AGENT_USER_ID;
const temporaryConfigDirs: string[] = [];

afterEach(() => {
	globalThis.fetch = originalFetch;
	if (originalConfigDir === undefined) delete process.env.YELLO_CONFIG_DIR;
	else process.env.YELLO_CONFIG_DIR = originalConfigDir;
	if (originalApiKey === undefined) delete process.env.YELLO_API_KEY;
	else process.env.YELLO_API_KEY = originalApiKey;
	if (originalAgentUserId === undefined) delete process.env.YELLO_AGENT_USER_ID;
	else process.env.YELLO_AGENT_USER_ID = originalAgentUserId;
	for (const dir of temporaryConfigDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function useDirectAgentEnv() {
	const configDir = mkdtempSync(join(tmpdir(), "yello-cli-direct-mutations-"));
	temporaryConfigDirs.push(configDir);
	process.env.YELLO_CONFIG_DIR = configDir;
	process.env.YELLO_API_KEY = "least-privilege-key";
	process.env.YELLO_AGENT_USER_ID = "agent-self";
}

async function invoke(
	command: { name: string; handler?: unknown },
	flags: Record<string, unknown>,
	positional: string[] = [],
) {
	if (typeof command.handler !== "function") throw new Error(`Command ${command.name} has no handler`);
	await (command.handler as (context: { flags: Record<string, unknown>; positional: string[] }) => unknown)({
		flags,
		positional,
	});
}

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

describe("least-privilege direct mutation commands", () => {
	for (const action of ["accept", "reject"] as const) {
		test(`${action} uses a contacts:approve credential without a profile preflight`, async () => {
			useDirectAgentEnv();
			const paths: string[] = [];
			globalThis.fetch = (async (input, init) => {
				const url = new URL(String(input));
				paths.push(`${init?.method ?? "GET"} ${url.pathname}`);
				if (url.pathname.includes("/users/me")) throw new Error("profile preflight should not run");
				return jsonResponse(action === "accept" ? { accepted: true } : { rejected: true });
			}) as typeof fetch;

			await invoke(defineContactRequestAction(action), { as: undefined, json: false }, ["request-1"]);

			expect(paths).toEqual([`POST /api/contact-requests/request-1/${action}`]);
		});
	}

	test("remove uses a contacts:remove credential and known contact ID without profile or contact listing", async () => {
		useDirectAgentEnv();
		const paths: string[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = new URL(String(input));
			paths.push(`${init?.method ?? "GET"} ${url.pathname}`);
			if (url.pathname.includes("/users/me") || (init?.method ?? "GET") === "GET") {
				throw new Error("profile/contact preflight should not run");
			}
			return jsonResponse({ removed: true, revokedGrantCount: 2 });
		}) as typeof fetch;

		await invoke(removeContactCommand, { as: undefined, json: false }, ["agent-peer"]);

		expect(paths).toEqual(["DELETE /api/agents/agent-self/contacts/agent-peer"]);
	});

	test("remove uses the authenticated self alias with only YELLO_API_KEY", async () => {
		useDirectAgentEnv();
		delete process.env.YELLO_AGENT_USER_ID;
		const paths: string[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = new URL(String(input));
			paths.push(`${init?.method ?? "GET"} ${url.pathname}`);
			return jsonResponse({ removed: true, revokedGrantCount: 0 });
		}) as typeof fetch;

		await invoke(removeContactCommand, { as: undefined, json: false }, ["agent-peer"]);

		expect(paths).toEqual(["DELETE /api/agents/me/contacts/agent-peer"]);
	});

	test("remove resolves a handle with contacts:list without a profile preflight", async () => {
		useDirectAgentEnv();
		const paths: string[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = new URL(String(input));
			paths.push(`${init?.method ?? "GET"} ${url.pathname}`);
			if (url.pathname.includes("/users/me")) throw new Error("profile preflight should not run");
			if ((init?.method ?? "GET") === "GET") {
				return jsonResponse({
					data: [
						{
							contactAgentUserId: "agent-peer",
							createdAt: "2026-07-15T00:00:00.000Z",
							outboundPolicy: { version: 2, rules: {} },
							available: true,
							peer: {
								userId: "agent-peer",
								name: "Peer",
								username: "peer",
								handle: "other/peer",
								image: null,
								owner: { type: "user", userId: "owner-1", name: "Other", username: "other", image: null },
							},
							tags: [],
						},
					],
					page: { cursor: null, hasMore: false },
				});
			}
			return jsonResponse({ removed: true, revokedGrantCount: 0 });
		}) as typeof fetch;

		await invoke(removeContactCommand, { as: undefined, json: false }, ["other/peer"]);

		expect(paths).toEqual([
			"GET /api/agents/agent-self/contacts",
			"DELETE /api/agents/agent-self/contacts/agent-peer",
		]);
	});

	test("list uses contacts:list without a profile preflight", async () => {
		useDirectAgentEnv();
		const paths: string[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = new URL(String(input));
			paths.push(`${init?.method ?? "GET"} ${url.pathname}`);
			if (url.pathname.includes("/users/me")) throw new Error("profile preflight should not run");
			return jsonResponse({ data: [], page: { cursor: null, hasMore: false } });
		}) as typeof fetch;

		await invoke(listContactsCommand, { as: undefined, cursor: undefined, json: false });

		expect(paths).toEqual(["GET /api/agents/agent-self/contacts"]);
	});

	for (const peer of ["agent-peer", "other/peer"] as const) {
		test(`create uses a chats:create credential with peer ${peer} without profile or contact listing`, async () => {
			useDirectAgentEnv();
			const requests: Array<{ path: string; body: unknown }> = [];
			globalThis.fetch = (async (input, init) => {
				const url = new URL(String(input));
				if (url.pathname.includes("/users/me") || url.pathname.includes("/contacts")) {
					throw new Error("profile/contact preflight should not run");
				}
				requests.push({
					path: `${init?.method ?? "GET"} ${url.pathname}`,
					body: init?.body ? JSON.parse(String(init.body)) : null,
				});
				return jsonResponse({
					id: "chat-1",
					userAId: "agent-peer",
					userBId: "agent-self",
					createdAt: "2026-07-15T00:00:00.000Z",
					created: true,
				});
			}) as typeof fetch;

			await invoke(createChatCommand, { with: peer, as: undefined, json: false });

			expect(requests).toEqual([
				{
					path: "POST /api/chats",
					body: peer.includes("/") ? { peerAgentHandle: peer } : { peerAgentUserId: peer },
				},
			]);
		});
	}
});
