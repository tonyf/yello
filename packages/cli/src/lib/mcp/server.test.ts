import { afterEach, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseAgentHandle } from "@/lib/identity";
import { CliError } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";
import { codexBinding } from "./binding";
import { toolInputs } from "./contract";
import { createAgentMcpServer } from "./server";
import { AgentTools } from "./tools";

const chatId = "00000000-0000-4000-8000-000000000001";

const peerId = "00000000-0000-4000-8000-000000000002";

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture(options: { uncertain?: boolean; revoked?: () => boolean; staleAt?: "runtime" | "call" } = {}) {
	const calls: Array<{ context: string; action: string; payload: unknown }> = [];
	const created: string[] = [];
	const profiles: string[] = [];
	const completed = new Set<string>();
	const destroyed = new Set<string>();

	const tools = new AgentTools(
		(caller) => {
			const binding = codexBinding(caller);

			return {
				...binding,
				assertCurrent() {
					if (
						options.staleAt === "call" &&
						destroyed.has(binding.context.key) &&
						completed.has(binding.context.key)
					)
						throw new CliError("Host binding changed", "native_binding_mismatch");
				},
			};
		},
		{
			runtime: async (binding) => {
				const id = binding.context.key;

				const assertCurrent = () => {
					if (options.revoked?.()) throw new CliError("Selection changed", "session_changed");

					if (options.staleAt === "runtime" && completed.has(id))
						throw new CliError("Selection changed after write", "session_changed");
				};

				return {
					agent: { id, handle: `alice/${id.slice(6)}`, kind: "ephemeral" },
					auth: {
						destroy() {
							destroyed.add(id);
						},
					},
					assertCurrent,
					api: {
						profile: async (handle: string) => {
							profiles.push(handle);

							return { agent: { agentId: peerId } };
						},
						createChat: async (from: string, to: string) => {
							assertCurrent();
							created.push(`${from}:${to}`);
							await Bun.sleep(from.endsWith("first") ? 20 : 1);

							return { id: chatId };
						},
						messages: async () => ({ data: ["history"], hasMore: false }),
						updateSelf: async (input: unknown) => ({ id, ...(input as object) }),
					},
				} as unknown as AgentRuntime;
			},
			delivery: async (action, payload, runtime, context) => {
				runtime?.assertCurrent();
				calls.push({ context: context!.key, action, payload });

				if (options.uncertain) throw new TypeError("Connection ended after write");
				completed.add(context!.key);

				return { agent: runtime!.agent.id, action, payload: payload as object } as never;
			},
		},
	);

	const server = createAgentMcpServer(tools);
	const client = new Client({ name: "legacy-host-test", version: "1" });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await server.connect(serverTransport);
	await client.connect(clientTransport);
	cleanup.push(
		() => tools.close(),
		() => server.close(),
		() => client.close(),
	);

	const call = (name: string, args: Record<string, unknown>, threadId?: string) =>
		client.callTool({ name, arguments: args, _meta: threadId ? { threadId } : undefined });

	return { client, call, calls, created, profiles };
}

test("legacy MCP hosts discover agent and swarm tools without identity selectors", async () => {
	const { client, call } = await fixture();
	const listed = await client.listTools();
	expect(listed.tools).toHaveLength(37);
	expect(listed.tools.some((tool) => tool.name === "create_chat" || tool.name === "switch_identity")).toBe(false);
	expect(listed.tools.every((tool) => tool.outputSchema !== undefined)).toBe(true);
	const missing = await call("list_chats", {});
	expect(missing.isError).toBe(true);
	expect(missing.structuredContent).toMatchObject({ error: { code: "mcp_context_required" } });

	const forged = await call(
		"send_message",
		{ peer_handle: "alice/peer", content: "hello", acting_agent: "alice/other" },
		"first",
	);

	expect(forged.isError).toBe(true);
});

test("overlapping host calls retain their own identity and implicit chat creation", async () => {
	const { call, calls, created } = await fixture();

	const results = await Promise.all([
		call("send_message", { peer_handle: "alice/peer", content: "first message" }, "first"),
		call("send_message", { peer_handle: "alice/peer", content: "second message" }, "second"),
	]);

	expect(results.every((result) => !result.isError)).toBe(true);
	expect(created.sort()).toEqual([`codex:first:${peerId}`, `codex:second:${peerId}`]);
	expect(calls).toEqual([
		expect.objectContaining({
			context: "codex:second",
			payload: expect.objectContaining({ content: "second message" }),
		}),
		expect.objectContaining({
			context: "codex:first",
			payload: expect.objectContaining({ content: "first message" }),
		}),
	]);
	expect(results[0].structuredContent).toMatchObject({ data: { chat_id: chatId, result: { agent: "codex:first" } } });
});

test.each(["", "@"])("full-length %s agent handles reach messaging and delivery selection", async (prefix) => {
	const canonical = `${"a".repeat(32)}/${"b".repeat(32)}`;
	const peer = `${prefix}${canonical}`;
	const { client, call, profiles } = await fixture();

	expect(parseAgentHandle(peer).handle).toBe(canonical);
	expect((await call("send_message", { peer_handle: peer, content: "Coordinate review" }, "first")).isError).toBe(
		false,
	);
	expect(profiles).toEqual([canonical]);
	expect(toolInputs.configure_delivery.safeParse({ action: "peers", peers: [peer] }).success).toBe(true);

	const catalog = await client.listTools();

	for (const name of ["send_message", "configure_delivery"]) {
		const properties = catalog.tools.find((tool) => tool.name === name)?.inputSchema.properties as Record<
			string,
			{ maxLength: number; items: { maxLength: number } }
		>;

		const bound = name === "send_message" ? properties.peer_handle.maxLength : properties.peers.items.maxLength;

		expect(peer.length).toBeLessThanOrEqual(bound);
	}
});

test("oversized peer handles fail before profile lookup", async () => {
	const peer = `@${"a".repeat(32)}/${"b".repeat(33)}`;
	const { call, profiles } = await fixture();
	const result = await call("send_message", { peer_handle: peer, content: "Coordinate review" }, "first");

	expect(result.isError).toBe(true);
	expect(profiles).toHaveLength(0);
	expect(toolInputs.configure_delivery.safeParse({ action: "peers", peers: [peer] }).success).toBe(false);
});

test("history reads do not acknowledge delivery; exact receipt and atomic reply reach coordinator", async () => {
	const { call, calls } = await fixture();
	await call("read_chat", { chat_id: chatId }, "first");
	expect(calls).toHaveLength(0);
	const receipt = { chat: chatId, batch: "batch-1", receipt: "receipt-1" };
	await call("read_batch", receipt, "first");
	await call("acknowledge_batch", { ...receipt, reply: "Confirmed" }, "first");
	expect(calls.map(({ action }) => action)).toEqual(["read", "ack"]);
	expect(calls[1].payload).toEqual({ ...receipt, reply: "Confirmed" });
});

test("an uncertain send returns the stable application request ID and resolved chat", async () => {
	const { call } = await fixture({ uncertain: true });
	const requestId = crypto.randomUUID();

	const result = await call(
		"send_message",
		{ peer_handle: "alice/peer", content: "hello", request_id: requestId },
		"first",
	);

	expect(result.isError).toBe(true);
	expect(result.structuredContent).toMatchObject({
		error: { code: "delivery_outcome_unknown", details: { chat_id: chatId, request_id: requestId } },
	});
});

test("an identity change rejects subsequent writes", async () => {
	let revoked = false;
	const { call, calls } = await fixture({ revoked: () => revoked });
	await call("send_message", { chat_id: chatId, content: "before" }, "first");
	revoked = true;
	const result = await call("send_message", { chat_id: chatId, content: "after" }, "first");
	expect(result.isError).toBe(true);
	expect(result.structuredContent).toMatchObject({ error: { code: "session_changed" } });
	expect(calls).toHaveLength(1);
});

test.each(["runtime", "call"] as const)(
	"post-send %s binding failures preserve each concurrent operation",
	async (staleAt) => {
		const { call, calls } = await fixture({ staleAt });
		const requestIds = [crypto.randomUUID(), crypto.randomUUID()];

		const results = await Promise.all(
			requestIds.map((requestId, index) =>
				call(
					"send_message",
					{ chat_id: chatId, content: `message ${index}`, request_id: requestId },
					`thread-${index}`,
				),
			),
		);

		expect(calls).toHaveLength(2);

		for (const [index, result] of results.entries())
			expect(result.structuredContent).toMatchObject({
				error: { code: "delivery_outcome_unknown", details: { chat_id: chatId, request_id: requestIds[index] } },
			});
	},
);

test.each(["runtime", "call", "transport"] as const)(
	"acknowledgment %s uncertainty preserves the exact receipt",
	async (stage) => {
		for (const reply of [undefined, "Confirmed"]) {
			const { call, calls } = await fixture(stage === "transport" ? { uncertain: true } : { staleAt: stage });
			const receipt = { chat: chatId, batch: "batch-1", receipt: "receipt-1" };
			const result = await call("acknowledge_batch", reply === undefined ? receipt : { ...receipt, reply }, "first");

			expect(calls).toHaveLength(1);
			expect(result.structuredContent).toMatchObject({
				error: { code: "delivery_outcome_unknown", details: receipt },
			});
		}
	},
);

test("owner approval cannot publish through a stale host binding", async () => {
	let current = true;
	let approve: () => void = () => {};

	let published = false;
	let destroyed = false;

	const operations = new AgentTools(
		() => ({
			context: { key: "codex:approval", harness: "codex", sessionId: "approval" },
			assertCurrent() {
				if (!current) throw new CliError("Host binding changed", "session_changed");
			},
		}),
		{
			runtime: async (_binding, callbacks) =>
				({
					agent: { id: peerId, handle: "alice/approval", kind: "ephemeral", organizationId: null },
					authAgentId: "auth-approval",
					assertCurrent() {},
					auth: {
						destroy() {
							destroyed = true;
						},
						agentStatus: async () => ({ agent_capability_grants: [] }),
						requestCapability: async () => {
							await callbacks?.onApprovalRequired?.({
								method: "device_authorization",
								verification_uri_complete: "https://example.com/approve",
								expires_in: 600,
								interval: 1,
							});
							await new Promise<void>((resolve) => {
								approve = resolve;
							});
						},
					},
					api: {
						changeVisibility: async () => {
							published = true;

							return {};
						},
					},
				}) as unknown as AgentRuntime,
			delivery: async () => {
				throw new Error("Not used");
			},
		},
	);

	try {
		const response = await operations.call(
			"set_visibility",
			{ visibility: "public" },
			{ signal: new AbortController().signal },
		);

		expect(response).toMatchObject({ ok: true, data: { state: "approval_required" } });
		current = false;
		approve();
		await Bun.sleep(0);
		expect(published).toBe(false);
		expect(destroyed).toBe(true);
		expect(operations.operations.list("codex:approval")).toMatchObject([
			{ state: "failed", error: { code: "session_changed" } },
		]);
	} finally {
		operations.close();
	}
});
