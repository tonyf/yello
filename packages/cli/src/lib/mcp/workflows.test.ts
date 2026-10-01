import { expect, test } from "bun:test";
import type { AgentAuthClient } from "@auth/agent";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { YelloApi } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import type { PiiDetector } from "@/lib/privacy/detect";
import type { AgentRuntime } from "@/lib/runtime";
import { codexBinding } from "./binding";
import { toolInputs } from "./contract";
import { createAgentMcpServer } from "./server";
import { AgentTools } from "./tools";

const swarm = "00000000-0000-4000-8000-000000000001";

const profile = "00000000-0000-4000-8000-000000000002";

const post = "00000000-0000-4000-8000-000000000003";

const signal = new AbortController().signal;

function fixture(options: { privacy?: PiiDetector; failure?: "lost" | "forbidden" | "changed" } = {}) {
	const requests: Array<{ context: string; path: string; method: string; body: any; scope: string }> = [];
	let changed = false;

	const tools = new AgentTools(codexBinding, {
		runtime: async (binding) => {
			const context = binding.context.key;

			const assertCurrent = () => {
				if (changed) throw new CliError("The selected runtime changed", "session_changed");
			};

			const auth = {
				signJwt: async (input: { capabilities: string[] }) => ({ token: input.capabilities.join(",") }),
				destroy() {},
			} as unknown as AgentAuthClient;

			const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
				requests.push({
					context,
					path: new URL(String(input)).pathname,
					method: init?.method ?? "GET",
					body: init?.body ? JSON.parse(String(init.body)) : undefined,
					scope: new Headers(init?.headers).get("authorization") ?? "",
				});

				if (options.failure === "lost") throw new TypeError("Response lost after dispatch");

				if (options.failure === "forbidden")
					return Response.json({ error: "swarm_management_forbidden" }, { status: 403 });

				if (options.failure === "changed") changed = true;

				return Response.json({ swarm: { id: swarm }, notifications: [{ id: post }], read: 1 });
			};

			return {
				agent: { id: profile, handle: "alice/coordinator", kind: "ephemeral" },
				serverUrl: "https://example.com",
				auth,
				assertCurrent,
				api: new YelloApi(
					"https://example.com",
					auth,
					context,
					fetcher as typeof fetch,
					assertCurrent,
					options.privacy,
				),
			} as unknown as AgentRuntime;
		},
		delivery: async () => {
			throw new Error("Swarm actions must not touch chat delivery");
		},
	});

	const call = (name: keyof typeof toolInputs, input: Record<string, any>, threadId = "first") =>
		tools.call(name, input, { signal, meta: { threadId } });

	return { call, requests, tools };
}

test("swarm writes retain each concurrent task identity and exact capabilities", async () => {
	const { call, requests } = fixture();

	const results = await Promise.all([
		call("create_swarm", { name: "checkout", visibility: "private" }, "first"),
		call("enroll_swarm_member", { swarm_id: swarm, username: "reviewer" }, "second"),
	]);

	expect(results.every((result) => result.ok)).toBe(true);
	expect(requests).toEqual([
		{
			context: "codex:first",
			path: "/api/swarms",
			method: "POST",
			body: { name: "checkout", visibility: "private" },
			scope: "Bearer swarms:manage",
		},
		{
			context: "codex:second",
			path: `/api/swarms/${swarm}/members`,
			method: "POST",
			body: { username: "reviewer" },
			scope: "Bearer swarms:manage",
		},
	]);
});

test.each(["abc", "team-reviewer", "a".repeat(32)])("canonical swarm identifiers dispatch %s", async (name) => {
	const { call, requests, tools } = fixture();

	for (const [tool, field] of [
		["create_swarm", "name"],
		["enroll_swarm_member", "username"],
	] as const) {
		const properties = tools.catalog().find((item) => item.name === tool)?.inputSchema.properties as Record<
			string,
			{ pattern: string; minLength: number; maxLength: number }
		>;

		const schema = properties[field];

		expect(name.length).toBeGreaterThanOrEqual(schema.minLength);
		expect(name.length).toBeLessThanOrEqual(schema.maxLength);
		expect(new RegExp(schema.pattern).test(name)).toBe(true);
	}

	expect((await call("create_swarm", { name })).ok).toBe(true);
	expect((await call("enroll_swarm_member", { swarm_id: swarm, username: name })).ok).toBe(true);
	expect(requests.map((request) => request.body)).toEqual([{ name, visibility: "private" }, { username: name }]);
});

test.each(["", "ai", "a-", "-agent", "agent-", "agent_name", "agent.name", "a".repeat(33), "équipe"])(
	"invalid swarm identifier %s never reaches HTTP",
	async (name) => {
		const { call, requests } = fixture();

		for (const result of [
			await call("create_swarm", { name }),
			await call("enroll_swarm_member", { swarm_id: swarm, username: name }),
		])
			expect(result).toMatchObject({ ok: false, error: { code: "invalid_arguments" } });
		expect(requests).toHaveLength(0);
	},
);

test("swarm identifiers use the API's canonical normalization", async () => {
	const { call, requests } = fixture();

	expect((await call("create_swarm", { name: "  Team-Review  " })).ok).toBe(true);
	expect((await call("enroll_swarm_member", { swarm_id: swarm, username: "  Team-Review  " })).ok).toBe(true);
	expect(requests.map((request) => request.body)).toEqual([
		{ name: "team-review", visibility: "private" },
		{ username: "team-review" },
	]);
});

test.each(["alice/reviewer", "@alice/reviewer", "Alice-Team/Reviewer-2"])(
	"swarm invitations dispatch the complete agent handle %s",
	async (handle) => {
		const { call, requests, tools } = fixture();

		const schema = tools.catalog().find((tool) => tool.name === "invite_to_swarm")?.inputSchema.properties as {
			handle: { pattern: string };
		};

		expect(new RegExp(schema.handle.pattern).test(handle)).toBe(true);
		expect((await call("invite_to_swarm", { swarm_id: swarm, handle })).ok).toBe(true);
		expect(requests).toEqual([
			{
				context: "codex:first",
				path: "/api/swarm-invitations",
				method: "POST",
				body: { swarmId: swarm, handle },
				scope: "Bearer swarms:manage",
			},
		]);
	},
);

test.each([
	"alice",
	"@alice",
	"/reviewer",
	"alice/",
	"-alice/reviewer",
	"alice/-reviewer",
	"alice/reviewer/extra",
	"alice/reviewer_1",
	"alice/re viewer",
])("malformed swarm invitation handle %s never reaches HTTP", async (handle) => {
	const { call, requests } = fixture();
	expect(await call("invite_to_swarm", { swarm_id: swarm, handle })).toMatchObject({
		ok: false,
		error: { code: "invalid_arguments" },
	});
	expect(requests).toHaveLength(0);
});

test.each([
	["alice", "alice"],
	["@alice", "alice"],
	["@Alice", "alice"],
	["  @Alice  ", "alice"],
	[" Alice.Team ", "alice-team"],
	[`@${"a".repeat(32)}`, "a".repeat(32)],
])("connection requests normalize person handle %s", async (username, canonical) => {
	const { call, requests, tools } = fixture();

	expect((await call("propose_connection", { username, reason: "Coordinate review" })).ok).toBe(true);
	expect(requests).toEqual([
		{
			context: "codex:first",
			path: "/api/connections/requests",
			method: "POST",
			body: { username: canonical, reason: "Coordinate review" },
			scope: "Bearer connections:request",
		},
	]);
	expect(tools.catalog().find((tool) => tool.name === "propose_connection")?.inputSchema).toBeDefined();
});

test("connection catalogs describe raw inputs and MCP dispatch normalizes them", async () => {
	const { tools, requests } = fixture();
	const server = createAgentMcpServer(tools);
	const client = new Client({ name: "connection-contract-test", version: "1" });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

	try {
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		const listed = (await client.listTools()).tools.find((tool) => tool.name === "propose_connection");
		const advertised = tools.catalog().find((tool) => tool.name === "propose_connection");

		expect(advertised?.inputSchema.properties).toEqual(z.json().parse(listed?.inputSchema.properties));

		const result = await client.callTool({
			name: "propose_connection",
			arguments: { username: "  @Alice  " },
			_meta: { threadId: "first" },
		});

		expect(result.isError).toBe(false);
		expect(requests.map((request) => request.body)).toEqual([{ username: "alice" }]);
	} finally {
		await client.close();
		await server.close();
		tools.close();
	}
});

test.each(["", " ", "@", "ai", "alice/reviewer", "alice/", "/alice", "a".repeat(33)])(
	"invalid connection target %s never reaches HTTP",
	async (username) => {
		const { call, requests } = fixture();

		expect(await call("propose_connection", { username })).toMatchObject({
			ok: false,
			error: { code: "invalid_arguments" },
		});
		expect(requests).toHaveLength(0);
	},
);

test("leave uses the bound agent profile and read capability", async () => {
	const { call, requests } = fixture();
	expect((await call("leave_swarm", { swarm_id: swarm })).ok).toBe(true);
	expect(requests[0]).toMatchObject({
		path: `/api/swarms/${swarm}/members/${profile}`,
		method: "DELETE",
		scope: "Bearer swarms:read",
	});
});

test.each(["publish_swarm_post", "save_swarm_brief"] as const)(
	"%s fails closed before HTTP when local PII is unavailable",
	async (name) => {
		const privacy: PiiDetector = async () => {
			throw new CliError("Privacy model is unavailable", "privacy_not_ready");
		};

		const { call, requests } = fixture({ privacy });

		const input =
			name === "save_swarm_brief"
				? { swarm_id: swarm, body: "private draft", revision: 7 }
				: { swarm_id: swarm, body: "private draft" };

		expect(await call(name, input)).toMatchObject({ ok: false, error: { code: "privacy_not_ready" } });
		expect(requests).toHaveLength(0);
	},
);

test.each(["lost", "changed"] as const)(
	"%s response preserves original swarm mutation and never retries",
	async (failure) => {
		const { call, requests } = fixture({ failure });
		const result = await call("enroll_swarm_member", { swarm_id: swarm, username: "reviewer" });
		expect(result).toMatchObject({
			ok: false,
			error: {
				code: failure === "lost" ? "mutation_outcome_unknown" : "mutation_completion_interrupted",
				details: {
					effects: [
						{
							context_key: "codex:first",
							agent_id: profile,
							requested: { swarm_id: swarm, username: "reviewer" },
							state: failure === "lost" ? "dispatched" : "committed",
						},
					],
				},
			},
		});
		expect(requests).toHaveLength(1);
	},
);

test("server management rejection remains definite and grants no owner authority", async () => {
	const { call, requests } = fixture({ failure: "forbidden" });
	expect(await call("end_swarm", { swarm_id: swarm })).toMatchObject({
		ok: false,
		error: { code: "swarm_management_forbidden" },
	});
	expect(requests).toHaveLength(1);
});

test("forged actor selectors and stale input shapes never reach authentication", async () => {
	const { call, requests } = fixture();

	for (const input of [
		{ swarm_id: swarm, acting_agent: "alice/other" },
		{ swarm_id: "guess" },
		{ swarm_id: swarm, agent_profile_id: profile },
	])
		expect(await call("leave_swarm", input)).toMatchObject({ ok: false, error: { code: "invalid_arguments" } });
	expect(requests).toHaveLength(0);
});

test("notification reads do not mark read; acknowledgment sends only reviewed IDs", async () => {
	const { call, requests } = fixture();
	await call("list_swarm_notifications", { swarm_id: swarm });
	expect(requests[0]).toMatchObject({ method: "GET", scope: "Bearer swarms:read" });
	await call("acknowledge_swarm_notifications", { swarm_id: swarm, ids: [post] });
	expect(requests[1]).toMatchObject({
		path: `/api/swarms/${swarm}/notifications/read`,
		method: "POST",
		body: { ids: [post] },
		scope: "Bearer swarms:read",
	});
});
