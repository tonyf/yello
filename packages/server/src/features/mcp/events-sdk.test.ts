import { createRequire } from "node:module";
import * as esmSdk from "@modelcontextprotocol/server";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";

// SAFETY: the pinned SDK ships equivalent CommonJS and ESM exports; test both installed bundles.
const commonJsSdk = createRequire(import.meta.url)("@modelcontextprotocol/server") as typeof esmSdk;

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
	for (const close of cleanup.splice(0)) await close();
});

function fixture(sdk: typeof esmSdk, events?: { listChanged?: boolean }) {
	const handler = sdk.createMcpHandler(() => {
		const server = new sdk.McpServer(
			{ name: "synthetic-events-compatibility", version: "1" },
			{ capabilities: { tools: {}, ...(events ? { events } : {}) } },
		);

		server.registerTool("synthetic_read", { inputSchema: z.object({}) }, async () => ({ content: [] }));

		if (events)
			server.server.setRequestHandler(
				"events/list",
				{ params: z.object({}), result: z.object({ events: z.array(z.object({ name: z.string() })) }) },
				async () => ({ events: [{ name: "synthetic.available" }] }),
			);

		return server;
	});

	cleanup.push(handler.close);

	const rpc = async (method: string, params: Record<string, unknown> = {}, modern = true, status = 200) => {
		const response = await handler.fetch(
			new Request("https://fixture.test/mcp", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					...(modern ? { "Mcp-Method": method } : {}),
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: crypto.randomUUID(),
					method,
					params: {
						...params,
						...(modern
							? {
									_meta: {
										[sdk.PROTOCOL_VERSION_META_KEY]: "2026-07-28",
										[sdk.CLIENT_INFO_META_KEY]: { name: "synthetic-client", version: "1" },
										[sdk.CLIENT_CAPABILITIES_META_KEY]: {},
									},
								}
							: {}),
					},
				}),
			}),
		);

		const text = await response.text();

		const encoded = response.headers.get("content-type")?.startsWith("text/event-stream")
			? text
					.split("\n")
					.find((line) => line.startsWith("data: "))
					?.slice(6)
			: text;

		if (!encoded) throw new Error("Missing SDK response body");
		const body = JSON.parse(encoded);

		expect(response.status, JSON.stringify(body)).toBe(status);

		return body;
	};

	return { rpc };
}

test.each([
	["ESM", esmSdk],
	["CommonJS", commonJsSdk],
] as const)("%s modern discovery preserves opt-in Events capability and SDK dispatch", async (_format, sdk) => {
	const { rpc } = fixture(sdk, {});
	const discovery = await rpc("server/discover");

	expect(discovery.result.capabilities).toMatchObject({ tools: {}, events: {} });
	expect(discovery.result).toMatchObject({ supportedVersions: expect.arrayContaining(["2026-07-28"]) });
	expect((await rpc("events/list")).result).toMatchObject({ events: [{ name: "synthetic.available" }] });
	expect((await rpc("tools/list")).result.tools).toHaveLength(1);
});

test("list-change opt-in survives modern discovery", async () => {
	const { rpc } = fixture(esmSdk, { listChanged: true });

	expect((await rpc("server/discover")).result.capabilities.events).toEqual({ listChanged: true });
});

test("tool-only servers do not acquire an Events capability or handler", async () => {
	const { rpc } = fixture(esmSdk);

	expect((await rpc("server/discover")).result.capabilities).not.toHaveProperty("events");
	expect((await rpc("events/list", {}, true, 404)).error).toMatchObject({ code: -32601 });
});

test("legacy tool-only initialization remains unchanged", async () => {
	const { rpc } = fixture(esmSdk);

	const response = await rpc(
		"initialize",
		{ protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "synthetic-client", version: "1" } },
		false,
	);

	expect(response.result).toMatchObject({ protocolVersion: "2025-11-25", capabilities: { tools: {} } });
	expect(response.result.capabilities).not.toHaveProperty("events");
});
