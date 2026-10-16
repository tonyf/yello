import {
	CLIENT_CAPABILITIES_META_KEY,
	CLIENT_INFO_META_KEY,
	createMcpHandler,
	McpServer,
	PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { afterEach, expect, test, vi } from "vitest";
import { mcpAuthenticationMeta, registerMcpTools } from "./tool-server";

test("OAuth challenges distinguish authorization failures from domain denials", () => {
	const metadata = "https://fixture.test/.well-known/oauth-protected-resource/mcp";

	for (const code of [
		"permission_denied",
		"chat_participant_unavailable",
		"claim_rejected",
		"Requires capability unknown",
	])
		expect(mcpAuthenticationMeta({ status: 403, code }, metadata, ["chats:send"])).toBeUndefined();

	for (const code of ["hosted_agent_grant_required", "hosted_request_scope_required"])
		expect(mcpAuthenticationMeta({ status: 403, code }, metadata, ["chats:send"])).toMatchObject({
			"mcp/www_authenticate": [
				`Bearer resource_metadata="${metadata}", error="insufficient_scope", scope="chats:send"`,
			],
		});
	expect(mcpAuthenticationMeta({ status: 403, code: "Requires capability chats:read" }, metadata)).toMatchObject({
		"mcp/www_authenticate": [
			`Bearer resource_metadata="${metadata}", error="insufficient_scope", scope="chats:read"`,
		],
	});
	expect(mcpAuthenticationMeta({ status: 401, code: "api_error" }, metadata)).toMatchObject({
		"mcp/www_authenticate": [`Bearer resource_metadata="${metadata}", error="invalid_token"`],
	});
});

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
	for (const close of cleanup.splice(0)) await close();
});

function fixture() {
	const calls = vi.fn<Parameters<typeof registerMcpTools>[1]>(async (name, input, context) => ({
		ok: true,
		data: { name, input, marker: context.mcpReq._meta?.marker, absent: undefined },
	}));

	const handler = createMcpHandler(
		() => {
			const server = new McpServer(
				{ name: "synthetic-tool-contract", version: "1" },
				{ capabilities: { tools: {} } },
			);

			registerMcpTools(server, calls, {
				names: ["set_context", "send_message", "read_batch", "acknowledge_batch", "end_swarm"],
				descriptions: { read_batch: "Read the complete batch from its exact presented receipt." },
			});

			return server;
		},
		{ legacy: "reject" },
	);

	cleanup.push(handler.close);

	const rpc = async (method: string, params: Record<string, unknown> = {}) => {
		const response = await handler.fetch(
			new Request("https://fixture.test/mcp", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					"Mcp-Method": method,
					...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: crypto.randomUUID(),
					method,
					params: {
						...params,
						_meta: {
							[PROTOCOL_VERSION_META_KEY]: "2026-07-28",
							[CLIENT_INFO_META_KEY]: { name: "synthetic-test-client", version: "1" },
							[CLIENT_CAPABILITIES_META_KEY]: {},
							marker: "caller-data",
						},
					},
				}),
			}),
		);

		const body = await response.json();

		expect(response.status, JSON.stringify(body)).toBe(200);

		return body;
	};

	return { calls, rpc };
}

test("modern HTTP discovery exposes shared schemas, hints, and adapter descriptions", async () => {
	const { rpc } = fixture();
	const discovery = await rpc("server/discover");

	expect(discovery.result.capabilities).toMatchObject({ tools: {} });
	const { result } = await rpc("tools/list");

	expect(result.tools).toHaveLength(5);
	expect(result.tools.find((tool: { name: string }) => tool.name === "read_batch")).toMatchObject({
		description: "Read the complete batch from its exact presented receipt.",
		inputSchema: { required: ["batch", "receipt"], additionalProperties: false },
		annotations: { readOnlyHint: true, idempotentHint: true },
	});
	expect(result.tools.find((tool: { name: string }) => tool.name === "end_swarm")).toMatchObject({
		annotations: { destructiveHint: true, readOnlyHint: false },
	});
});

test("modern tool dispatch receives normalized inputs and encodes one consistent result", async () => {
	const { calls, rpc } = fixture();
	const { result } = await rpc("tools/call", { name: "set_context", arguments: { name: "  Display name  " } });

	expect(calls).toHaveBeenCalledTimes(1);
	expect(result.structuredContent).toEqual({
		ok: true,
		data: { name: "set_context", input: { name: "Display name" }, marker: "caller-data" },
	});
	expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
	expect(result.isError).toBe(false);
	expect(calls.mock.calls[0]?.[2].mcpReq.signal).toBeInstanceOf(AbortSignal);
});

test.each([
	{ name: "send_message", arguments: { peer_handle: "owner/peer", content: "hello", acting_agent: "owner/forged" } },
	{ name: "send_message", arguments: { peer_handle: "owner/peer", chat_id: crypto.randomUUID(), content: "hello" } },
	{ name: "read_batch", arguments: { chat: crypto.randomUUID(), batch: "batch" } },
	{ name: "read_batch", arguments: { batch: "batch", receipt: "receipt" } },
	{ name: "read_batch", arguments: { chat: crypto.randomUUID(), inbox: true, batch: "batch", receipt: "receipt" } },
	{ name: "acknowledge_batch", arguments: { inbox: true, batch: "batch", receipt: "receipt", reply: "hello" } },
])("invalid shared arguments never reach the adapter: $name", async (input) => {
	const { calls, rpc } = fixture();
	const response = await rpc("tools/call", input);

	expect(response.result?.isError ?? Boolean(response.error)).toBe(true);
	expect(calls).not.toHaveBeenCalled();
});

test("inbox receipts preserve their selector and never accept an implicit chat reply", async () => {
	const { calls, rpc } = fixture();
	const receipt = { inbox: true, batch: "event-batch", receipt: "event-receipt" };
	await rpc("tools/call", { name: "read_batch", arguments: receipt });
	await rpc("tools/call", { name: "acknowledge_batch", arguments: receipt });
	expect(calls.mock.calls.map(([name, input]) => ({ name, input }))).toEqual([
		{ name: "read_batch", input: receipt },
		{ name: "acknowledge_batch", input: receipt },
	]);
});

test("atomic receipt and reply inputs reach the adapter without implicit acknowledgment", async () => {
	const { calls, rpc } = fixture();
	const receipt = { chat: crypto.randomUUID(), batch: "presented-batch", receipt: "exact-receipt" };

	await rpc("tools/call", { name: "read_batch", arguments: receipt });
	expect(calls.mock.calls.map(([name]) => name)).toEqual(["read_batch"]);
	await rpc("tools/call", { name: "acknowledge_batch", arguments: { ...receipt, reply: "  Confirmed  " } });
	expect(calls.mock.calls[1]?.slice(0, 2)).toEqual(["acknowledge_batch", { ...receipt, reply: "Confirmed" }]);
});
