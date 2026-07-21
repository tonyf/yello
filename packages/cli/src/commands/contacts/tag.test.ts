import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tagCommand from "./tag";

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

async function invoke(flags: Record<string, unknown>, positional: string[]) {
	if (typeof tagCommand.handler !== "function") throw new Error("Tag command has no handler");
	await (tagCommand.handler as (context: { flags: Record<string, unknown>; positional: string[] }) => unknown)({
		flags,
		positional,
	});
}

function jsonResponse(body: unknown) {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { "content-type": "application/json" },
	});
}

describe("contacts tag", () => {
	test("resolves the contact, applies repeated add/remove flags, and patches final tags", async () => {
		const configDir = mkdtempSync(join(tmpdir(), "yello-cli-contact-tags-"));
		temporaryConfigDirs.push(configDir);
		process.env.YELLO_CONFIG_DIR = configDir;
		process.env.YELLO_API_KEY = "agent-key";
		process.env.YELLO_AGENT_USER_ID = "agent-self";
		const requests: Array<{ method: string; path: string; body: unknown }> = [];
		globalThis.fetch = (async (input, init) => {
			const url = new URL(String(input));
			requests.push({
				method: init?.method ?? "GET",
				path: url.pathname,
				body: init?.body ? JSON.parse(String(init.body)) : null,
			});
			if ((init?.method ?? "GET") === "GET") {
				return jsonResponse({
					data: [
						{
							id: "contact-1",
							contactId: "contact-1",
							contactAgentUserId: "agent-peer",
							tags: ["old", "work"],
							available: true,
							peer: {
								userId: "agent-peer",
								name: "Peer",
								username: "peer",
								handle: "other/peer",
								image: null,
								owner: { type: "user", userId: "owner-1", name: "Other", username: "other", image: null },
							},
							createdAt: "2026-07-15T00:00:00.000Z",
							outboundPolicy: { version: 2, rules: {} },
						},
					],
					pagination: { page: 1, pageSize: 100, total: 1, totalPages: 1 },
				});
			}
			return jsonResponse({ tags: ["work", "travel", "trip"] });
		}) as typeof fetch;

		await invoke({ as: undefined, add: ["Travel", "trip"], remove: ["old"], json: false }, ["agent-peer"]);

		expect(requests).toEqual([
			{ method: "GET", path: "/api/contacts", body: null },
			{
				method: "PATCH",
				path: "/api/contacts/contact-1",
				body: { tags: ["work", "travel", "trip"] },
			},
		]);
	});
});
