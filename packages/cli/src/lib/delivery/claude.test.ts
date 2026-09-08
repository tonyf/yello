import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Notification } from "@modelcontextprotocol/sdk/types.js";
import { CliError } from "@/lib/json-output";
import { type ChannelActions, ClaudeAdapter } from "./claude";
import { DELIVERY_INSTRUCTIONS } from "./envelope";
import type { NativePresentation } from "./offer";

const presentation: NativePresentation = {
	kind: "message",
	content: '{"type":"yello.delivery"}',
	receiverId: "receiver",
	batchId: "batch",
	chatId: "chat",
	offer: {
		offerId: "offer",
		via: "claude",
		at: 1,
		assignmentRevision: "revision",
		endpointEpoch: 1,
		routeRevision: 1,
	},
};
const selector = { receiverId: "receiver", batchId: "batch", revision: "revision" };
async function channel(overrides: Partial<ChannelActions> = {}, initialize = true) {
	const reads: unknown[] = [];
	const acknowledgements: unknown[] = [];
	const notifications: Notification[] = [];
	const state = { closed: 0 };
	const adapter = new ClaudeAdapter({
		read: async (input) => {
			reads.push(input);
			return { messages: [] };
		},
		acknowledge: async (input) => {
			acknowledgements.push(input);
			return { advanced: true };
		},
		closed: () => {
			state.closed++;
		},
		...overrides,
	});
	const client = new Client({ name: "fixture-claude", version: "1" });
	client.fallbackNotificationHandler = async (notification) => {
		notifications.push(notification);
	};
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await adapter.attach(serverTransport);
	if (initialize) await client.connect(clientTransport);
	return {
		adapter,
		client,
		clientTransport,
		serverTransport,
		reads,
		acknowledgements,
		notifications,
		state,
		async close() {
			await client.close();
			await adapter.close();
		},
	};
}

test("Claude declares experimental channel capabilities, tools and exact instructions", async () => {
	const f = await channel();
	try {
		expect(f.client.getServerCapabilities()).toEqual({ experimental: { "claude/channel": {} }, tools: {} });
		expect(f.client.getInstructions()).toBe(DELIVERY_INSTRUCTIONS);
		expect(await f.adapter.ready()).toBe(true);
		const tools = await f.client.listTools();
		expect(tools.tools.map((tool) => tool.name)).toEqual(["read_batch", "acknowledge_batch"]);
		expect(tools.tools[0]?.inputSchema.required).toEqual(["receiverId", "batchId", "revision"]);
		expect(tools.tools[1]?.inputSchema.properties).toHaveProperty("connectionGeneration");
		expect(tools.tools[0]?.inputSchema.properties).toMatchObject({
			receiverId: { minLength: 1 },
			batchId: { minLength: 1 },
			revision: { minLength: 1 },
		});
	} finally {
		await f.close();
	}
});

test("notification is forbidden until MCP initialization completes", async () => {
	const f = await channel({}, false);
	try {
		expect(await f.adapter.ready()).toBe(false);
		expect(await f.adapter.submit(presentation)).toMatchObject({ kind: "rejected" });
		expect(f.notifications).toEqual([]);
		await f.client.connect(f.clientTransport);
		expect(await f.adapter.ready()).toBe(true);
	} finally {
		await f.close();
	}
});

test("notification success returns settlement data with identifier-keyed meta and proves no receipt", async () => {
	const f = await channel();
	try {
		expect(await f.adapter.submit(presentation)).toMatchObject({
			kind: "success",
		});
		expect(f.notifications).toHaveLength(1);
		expect(f.notifications[0]).toMatchObject({
			method: "notifications/claude/channel",
			params: {
				content: presentation.content,
				meta: { batch_id: "batch", receiver_id: "receiver", assignment_revision: "revision", chat_id: "chat" },
			},
		});
		expect(f.acknowledgements).toEqual([]);
	} finally {
		await f.close();
	}
});

test("probe notification uses connection_generation in place of chat_id", async () => {
	const f = await channel();
	try {
		await f.adapter.submit({
			kind: "probe",
			content: "probe content",
			receiverId: "receiver",
			batchId: "probe-generation",
			connectionGeneration: "generation",
			offer: presentation.offer,
		});
		expect(f.notifications[0]?.params).toEqual({
			content: "probe content",
			meta: {
				batch_id: "probe-generation",
				receiver_id: "receiver",
				assignment_revision: "revision",
				connection_generation: "generation",
			},
		});
	} finally {
		await f.close();
	}
});

test("read and acknowledgement delegate validated selectors and return MCP JSON text wrappers", async () => {
	const f = await channel();
	try {
		expect(await f.client.callTool({ name: "read_batch", arguments: selector })).toEqual({
			content: [{ type: "text", text: '{"messages":[]}' }],
		});
		expect(
			await f.client.callTool({
				name: "acknowledge_batch",
				arguments: { ...selector, connectionGeneration: "generation" },
			}),
		).toEqual({ content: [{ type: "text", text: '{"advanced":true}' }] });
		expect(f.reads).toEqual([selector]);
		expect(f.acknowledgements).toEqual([{ ...selector, connectionGeneration: "generation" }]);
	} finally {
		await f.close();
	}
});

test("operational tool errors preserve code and message with isError", async () => {
	const f = await channel({
		read: async () => {
			throw new CliError("The named batch is unknown.", "batch_unknown");
		},
	});
	try {
		expect(await f.client.callTool({ name: "read_batch", arguments: selector })).toEqual({
			isError: true,
			content: [
				{ type: "text", text: JSON.stringify({ code: "batch_unknown", message: "The named batch is unknown." }) },
			],
		});
		expect(
			await f.client.callTool({ name: "acknowledge_batch", arguments: { receiverId: "receiver" } }),
		).toMatchObject({ isError: true });
		expect(f.acknowledgements).toEqual([]);
	} finally {
		await f.close();
	}
});

test("closed transport before notification is definitive and a failed write is uncertain", async () => {
	const f = await channel();
	try {
		const server = await f.adapter.server;
		const notify = server.notification.bind(server);
		server.notification = async () => {
			throw new Error("write failed");
		};
		expect(await f.adapter.submit(presentation)).toMatchObject({ kind: "uncertain" });
		server.notification = notify;
		await f.client.close();
		expect(f.state.closed).toBeGreaterThan(0);
		expect(await f.adapter.submit(presentation)).toMatchObject({ kind: "rejected" });
	} finally {
		await f.close();
	}
});

test("cancellation and deadline after notification writing starts are uncertain", async () => {
	const f = await channel();
	try {
		const server = await f.adapter.server;
		const started = Promise.withResolvers<void>();
		const written = Promise.withResolvers<void>();
		server.notification = async () => {
			started.resolve();
			return written.promise;
		};
		const abort = new AbortController();
		const pending = f.adapter.submit(presentation, { signal: abort.signal });
		await started.promise;
		abort.abort();
		expect(await pending).toMatchObject({ kind: "uncertain" });
		expect(await f.adapter.submit(presentation, { deadline: performance.now() + 10 })).toMatchObject({
			kind: "uncertain",
		});
		written.resolve();
	} finally {
		await f.close();
	}
});

test("MCP SDK loads only on the Claude constructor path", async () => {
	const module = `${import.meta.dir}/claude.ts`;
	const script = `const {ClaudeAdapter}=await import(${JSON.stringify(module)}); const count=()=>Object.keys(require.cache).filter(path=>path.includes('@modelcontextprotocol/sdk')).length; const before=count(); const adapter=new ClaudeAdapter({read:async()=>({}),acknowledge:async()=>({}),closed:()=>{}}); await adapter.server; const after=count(); await adapter.close(); console.log(JSON.stringify({before,after}));`;
	const child = Bun.spawn([process.execPath, "--eval", script], {
		cwd: import.meta.dir,
		stdout: "pipe",
		stderr: "pipe",
	});
	const [output, error, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	expect(code, error).toBe(0);
	expect(JSON.parse(output)).toMatchObject({ before: 0, after: expect.any(Number) });
	expect(JSON.parse(output).after).toBeGreaterThan(0);
});
