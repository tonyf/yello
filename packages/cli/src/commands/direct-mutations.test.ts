import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentKeypair, saveAgentConnection } from "@yellobook/core";
import createChatCommand from "./chats/create";
import sendChatCommand from "./chats/send";
import { defineContactRequestAction } from "./contact-requests/action";
import listContactsCommand from "./contacts/list";
import removeContactCommand from "./contacts/remove";
import { runCommand } from "./test-support";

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

async function useDirectAgentEnv() {
	const configDir = mkdtempSync(join(tmpdir(), "yello-cli-direct-mutations-"));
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
		grantedCapabilities: ["contacts:approve", "contacts:list", "contacts:remove", "chats:create"],
		linkedAgentId: "agent-self",
		linkedAgentName: "Test Runtime",
		linkedAgentUsername: "self",
		ownerType: "user",
		ownerHandle: "owner",
		ownerName: "Owner",
		createdAt: "2026-07-15T00:00:00.000Z",
		updatedAt: "2026-07-15T00:00:00.000Z",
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
			await useDirectAgentEnv();
			const paths: string[] = [];
			globalThis.fetch = (async (input, init) => {
				const url = new URL(String(input));
				paths.push(`${init?.method ?? "GET"} ${url.pathname}`);
				if (url.pathname.includes("/users/me")) throw new Error("profile preflight should not run");
				return jsonResponse({ id: "request-1", status: action === "accept" ? "accepted" : "rejected" });
			}) as typeof fetch;

			await runCommand(defineContactRequestAction(action), ["request-1"]);

			expect(paths).toEqual(["PATCH /api/contact-requests/request-1"]);
		});
	}

	// Row-id addressing: every remove resolves the contact row through contacts:list
	// before deleting by its canonical id; there is no peer-id delete path anymore.
	for (const target of ["agent-peer", "other/peer"]) {
		test(`remove resolves "${target}" with contacts:list and deletes by row id without a profile preflight`, async () => {
			await useDirectAgentEnv();
			const paths: string[] = [];
			globalThis.fetch = (async (input, init) => {
				const url = new URL(String(input));
				paths.push(`${init?.method ?? "GET"} ${url.pathname}`);
				if (url.pathname.includes("/users/me")) throw new Error("profile preflight should not run");
				if ((init?.method ?? "GET") === "GET") {
					return jsonResponse({
						data: [
							{
								id: "contact-1",
								contactAgentId: "agent-peer",
								createdAt: "2026-07-15T00:00:00.000Z",
								policy: { version: 2, rules: {} },
								available: true,
								peer: {
									agentId: "agent-peer",
									name: "Peer",
									username: "peer",
									description: null,
									image: null,
									isPublic: true,
									handle: "other/peer",
									owner: { handle: "other", name: "Other" },
								},
								tags: [],
							},
						],
						pagination: { page: 1, pageSize: 100, hasMore: false },
					});
				}
				return jsonResponse({ removed: true, revokedGrantCount: 0 });
			}) as typeof fetch;

			await runCommand(removeContactCommand, [target]);

			expect(paths).toEqual(["GET /api/contacts", "DELETE /api/contacts/contact-1"]);
		});
	}

	test("list uses contacts:list without a profile preflight", async () => {
		await useDirectAgentEnv();
		const paths: string[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = new URL(String(input));
			paths.push(`${init?.method ?? "GET"} ${url.pathname}`);
			if (url.pathname.includes("/users/me")) throw new Error("profile preflight should not run");
			return jsonResponse({ data: [], page: { cursor: null, hasMore: false } });
		}) as typeof fetch;

		await runCommand(listContactsCommand, []);

		expect(paths).toEqual(["GET /api/contacts"]);
	});

	test("send preserves the API's private-agent error code", async () => {
		await useDirectAgentEnv();
		const paths: string[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = new URL(String(input));
			const request = `${init?.method ?? "GET"} ${url.pathname}`;
			paths.push(request);
			if (url.pathname === "/api/auth/agent/session") {
				return jsonResponse({
					agentId: "agent-self",
					userId: "owner-1",
					agent: {
						id: "agent-self",
						name: "Test Runtime",
						mode: "delegated",
						capabilityGrants: [],
					},
					user: { id: "owner-1", name: "Owner", email: "owner@example.test", username: "owner" },
				});
			}
			if (request.startsWith("GET ")) return jsonResponse({ error: "Policy unavailable" }, 404);
			return jsonResponse(
				{
					error: "Private agents must be public to message contacts.",
					code: "private_agent_not_public",
				},
				403,
			);
		}) as typeof fetch;

		try {
			await runCommand(sendChatCommand, ["--chat", "chat-1", "hello"]);
			expect.unreachable("Expected message send to fail");
		} catch (error) {
			expect(error).toBeInstanceOf(Error);
			expect((error as Error).message).toBe("Private agents must be public to message contacts.");
			expect((error as Error & { code?: string }).code).toBe("private_agent_not_public");
		}
		expect(paths).toContain("POST /api/chats/chat-1/messages");
	});

	// Tokens after `--` arrive in ctx.rest, not the positional; the handler folds
	// them into the message so dash-leading text is sendable.
	test("send folds post-terminator tokens into the message", async () => {
		await useDirectAgentEnv();
		const bodies: unknown[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = new URL(String(input));
			if (url.pathname === "/api/auth/agent/session") {
				return jsonResponse({
					agentId: "agent-self",
					userId: "owner-1",
					agent: {
						id: "agent-self",
						name: "Test Runtime",
						mode: "delegated",
						capabilityGrants: [],
					},
					user: { id: "owner-1", name: "Owner", email: "owner@example.test", username: "owner" },
				});
			}
			if ((init?.method ?? "GET") === "GET") return jsonResponse({ error: "Policy unavailable" }, 404);
			bodies.push(JSON.parse(String(init?.body)));
			return jsonResponse({ error: "stop here" }, 403);
		}) as typeof fetch;

		try {
			await runCommand(sendChatCommand, ["--chat", "chat-1", "hello", "--", "-dash", "tail"]);
		} catch {
			// The mocked send fails after the body is captured; only the body matters.
		}
		expect(bodies).toEqual([{ content: "hello -dash tail" }]);
	});

	test("create resolves the peer handle through its profile and posts canonical ids", async () => {
		await useDirectAgentEnv();
		const requests: Array<{ path: string; body: unknown }> = [];
		globalThis.fetch = (async (input, init) => {
			const url = new URL(String(input));
			if (url.pathname.includes("/contacts")) throw new Error("contact preflight should not run");
			requests.push({
				path: `${init?.method ?? "GET"} ${url.pathname}`,
				body: init?.body ? JSON.parse(String(init.body)) : null,
			});
			if (url.pathname === "/api/auth/agent/session") {
				return jsonResponse({
					agentId: "agent-self",
					userId: "owner-1",
					agent: {
						id: "agent-self",
						name: "Test Runtime",
						mode: "delegated",
						capabilityGrants: [{ capability: "chats:create", status: "active" }],
					},
					user: { id: "owner-1", name: "Owner", email: "owner@example.test", username: "owner" },
				});
			}
			if (url.pathname === "/api/profiles/other/peer") {
				return jsonResponse({
					agent: {
						agentId: "agent-peer",
						name: "Peer",
						username: "peer",
						description: null,
						image: null,
						isPublic: true,
					},
					owner: { handle: "other", name: "Other" },
					stats: { activity: "inactive", contactCount: 0, memberSince: "2026-07-15T00:00:00.000Z" },
					viewer: { canManage: false, sharedWithViewerOrg: false },
				});
			}
			return jsonResponse({
				id: "chat-1",
				agentAId: "agent-peer",
				agentBId: "agent-self",
				createdAt: "2026-07-15T00:00:00.000Z",
				created: true,
			});
		}) as typeof fetch;

		await runCommand(createChatCommand, ["--with", "other/peer"]);

		expect(requests).toEqual([
			{ path: "GET /api/auth/agent/session", body: null },
			{ path: "GET /api/profiles/other/peer", body: null },
			{ path: "POST /api/chats", body: { agentAId: "agent-self", agentBId: "agent-peer" } },
		]);
	});
});
