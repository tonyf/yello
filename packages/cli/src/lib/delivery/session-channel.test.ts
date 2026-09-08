import { expect, spyOn, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { TICK_IDLE_MS } from "./constants";
import { deliveryContent, probeContent } from "./envelope";
import {
	batch,
	chatId,
	deadline,
	fixture,
	generation,
	identityId,
	otherChat,
	runtimeId,
	selected,
} from "./fixtures/journal";
import { connectChannel, entry, runtimeFixture, until } from "./fixtures/runtime";
import { wire } from "./fixtures/stream-scenarios";
import * as processIdentityModule from "./process-identity";
import { processIdentity } from "./process-identity";
import { ChannelBinding } from "./session-channel";

const ToolResult = z.object({
	isError: z.boolean().optional(),
	content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
});
const Envelope = z.object({
	type: z.string(),
	receiverId: z.string(),
	assignmentRevision: z.string(),
	batchId: z.string().optional(),
	probeId: z.string().optional(),
	connectionGeneration: z.string().optional(),
});

test("real CLI channel with stale environment and no binding delivers nothing", async () => {
	const f = await runtimeFixture("claude");
	const channel = await connectChannel(f.env);
	try {
		expect((await channel.client.listTools()).tools.map((tool) => tool.name)).toEqual([
			"read_batch",
			"acknowledge_batch",
		]);
		await Bun.sleep(TICK_IDLE_MS + 100);
		expect(channel.events).toEqual([]);
		expect(f.api.requests).toEqual([]);
		expect(f.journal.endpointLock(f.receiver.endpoint_key, deadline())).toBeNull();
		const result = ToolResult.parse(
			await channel.client.callTool({
				name: "read_batch",
				arguments: { receiverId: f.receiver.id, batchId: "batch", revision: f.receiver.assignment_revision },
			}),
		);
		expect(result.isError).toBe(true);
		expect(JSON.parse(result.content[0]?.text ?? "{}").code).toBe("channel_unbound");
	} finally {
		await channel.client.close();
		f.api.close();
	}
});

test("real CLI bound channel verifies probes, reads and acknowledges messages, and cleans up on stdin close", async () => {
	const f = await runtimeFixture("claude");
	const start = processIdentity(process.pid);
	if (!start) throw new Error("No process identity");
	f.journal.registerBinding(
		{ pid: process.pid, processStart: start, contextKey: f.receiver.context_key, hookStart: start },
		Date.now(),
		deadline(),
	);
	const channel = await connectChannel(f.env);
	try {
		await until(() => channel.events.length > 0);
		const probe = Envelope.parse(JSON.parse(channel.events[0]?.content ?? "{}"));
		expect(probe.type).toBe("yello.probe");
		const connection = f.journal.connection(f.receiver.id, deadline());
		if (!connection) throw new Error("No connection");
		expect(channel.events[0]).toEqual({
			content: probeContent(f.receiver.id, f.receiver.assignment_revision, connection.generation),
			meta: {
				batch_id: `probe-${connection.generation}`,
				receiver_id: f.receiver.id,
				assignment_revision: f.receiver.assignment_revision,
				connection_generation: connection.generation,
			},
		});
		const ack = ToolResult.parse(
			await channel.client.callTool({
				name: "acknowledge_batch",
				arguments: {
					receiverId: probe.receiverId,
					revision: probe.assignmentRevision,
					batchId: probe.probeId,
					connectionGeneration: probe.connectionGeneration,
				},
			}),
		);
		expect(ack).toEqual({
			content: [{ type: "text", text: JSON.stringify({ batchId: probe.probeId, advanced: true }) }],
		});
		expect(f.journal.connection(f.receiver.id, deadline())?.verified_at).toBeNumber();
		for (const stream of f.streams) stream.send(wire([{ type: "batch", batch: batch() }]));
		await until(() => channel.events.length === 2);
		const message = Envelope.parse(JSON.parse(channel.events[1]?.content ?? "{}"));
		expect(message.type).toBe("yello.delivery");
		const head = f.journal.head(f.receiver.id, deadline());
		if (!head) throw new Error("No offered head");
		expect(head.phase).toBe("offered");
		expect(channel.events[1]).toEqual({
			content: deliveryContent({ ...head, offers: head.offers - 1 }, f.receiver),
			meta: {
				batch_id: head.id,
				receiver_id: f.receiver.id,
				assignment_revision: f.receiver.assignment_revision,
				chat_id: head.chat_id,
			},
		});
		const input = { receiverId: message.receiverId, revision: message.assignmentRevision, batchId: message.batchId };
		f.api.httpResponses.set(`GET /api/chats/${chatId}/messages`, () =>
			Response.json({
				data: [
					{
						seqNum: 0,
						body: JSON.stringify({
							chatId,
							clientMessageId: "message-0",
							fromAgentId: runtimeId,
							toAgentId: identityId,
							content: "Visible body",
							contentSha256: "hash",
							signature: { kid: "key", alg: "EdDSA", value: "sig", createdAt: generation },
						}),
					},
				],
				tail: 1,
			}),
		);
		const read = ToolResult.parse(await channel.client.callTool({ name: "read_batch", arguments: input }));
		expect(read.isError).toBeUndefined();
		expect(JSON.parse(read.content[0]?.text ?? "{}").messages[0].body).toBe("Visible body");
		const received = ToolResult.parse(await channel.client.callTool({ name: "acknowledge_batch", arguments: input }));
		expect(JSON.parse(received.content[0]?.text ?? "{}")).toEqual({ batchId: message.batchId, advanced: true });
		await channel.client.close();
		expect(f.journal.endpointLock(f.receiver.endpoint_key, deadline())).toBeNull();
		expect(f.journal.connection(f.receiver.id, deadline())?.active).toBe(0);
	} finally {
		await channel.client.close();
		f.api.close();
	}
});

test("real CLI channel re-checks tool binding and /clear stops old-context delivery while the process stays alive", async () => {
	const f = await runtimeFixture("claude");
	const start = processIdentity(process.pid);
	if (!start) throw new Error("No identity");
	f.journal.registerBinding(
		{ pid: process.pid, processStart: start, contextKey: f.receiver.context_key, hookStart: start },
		Date.now(),
		deadline(),
	);
	const channel = await connectChannel(f.env);
	const gate = Promise.withResolvers<Response>();
	try {
		await until(() => channel.events.length > 0);
		for (const stream of f.streams) stream.send(wire([{ type: "batch", batch: batch() }]));
		await until(() => channel.events.some((notice) => JSON.parse(notice.content).type === "yello.delivery"));
		const notice = channel.events.find((value) => JSON.parse(value.content).type === "yello.delivery");
		const message = Envelope.parse(JSON.parse(notice?.content ?? "{}"));
		const entered = Promise.withResolvers<void>();
		f.api.httpResponses.set(`GET /api/chats/${chatId}/messages`, () => {
			entered.resolve();
			return gate.promise;
		});
		const pending = channel.client.callTool({
			name: "read_batch",
			arguments: { receiverId: message.receiverId, revision: message.assignmentRevision, batchId: message.batchId },
		});
		await entered.promise;
		const count = channel.events.length;
		const pid = channel.transport.pid;
		f.journal.registerBinding(
			{
				pid: process.pid,
				processStart: start,
				contextKey: "claude:cleared",
				hookStart: start.replace(/\d+$/, (value) => String(BigInt(value) + 1n)),
			},
			Date.now(),
			deadline(),
		);
		gate.resolve(Response.json({ data: [] }));
		const result = ToolResult.parse(await pending);
		expect(result).toMatchObject({ isError: true });
		expect(JSON.parse(result.content[0]?.text ?? "{}")).toMatchObject({ code: "assignment_changed" });
		await until(() => f.journal.endpointLock(f.receiver.endpoint_key, deadline()) === null);
		for (const stream of f.streams) stream.send(wire([{ type: "batch", batch: batch(1) }]));
		await Bun.sleep(TICK_IDLE_MS + 100);
		expect(channel.events).toHaveLength(count);
		expect(channel.transport.pid).toBe(pid);
		expect((await channel.client.listTools()).tools).toHaveLength(2);
		expect(f.journal.receiver(f.receiver.id, deadline())).toMatchObject({
			enabled: 0,
			failure: { code: "claude_session_changed" },
		});
		const replacement = selected(f.journal, "claude:cleared", {
			serverUrl: f.api.serverUrl,
			endpoint: { harness: "claude", sessionId: "cleared" },
		});
		await until(() => channel.events.length > count);
		const next = Envelope.parse(JSON.parse(channel.events.at(-1)?.content ?? "{}"));
		expect(next.receiverId).toBe(replacement.id);
		expect(next.type).toBe("yello.probe");
		expect(channel.transport.pid).toBe(pid);
		expect(f.journal.endpointLock(replacement.endpoint_key, deadline())?.role).toBe("channel");
		const streamsBeforeRoute = f.streams.length;
		f.journal.claim(replacement.context_key, replacement.assignment_revision, otherChat, deadline());
		await until(() => f.streams.length >= streamsBeforeRoute + 2);
		for (const stream of f.streams.slice(streamsBeforeRoute))
			stream.send(
				wire([
					{ type: "source", source: { chatId: otherChat, generation, position: "0" } },
					{ type: "batch", batch: batch(0, otherChat) },
				]),
			);
		await until(() =>
			channel.events.some((notice) => {
				const envelope = Envelope.parse(JSON.parse(notice.content));
				return envelope.type === "yello.delivery" && envelope.receiverId === replacement.id;
			}),
		);
		expect(f.journal.head(replacement.id, deadline())).toMatchObject({ chat_id: otherChat, phase: "offered" });
		expect(channel.transport.pid).toBe(pid);
	} finally {
		gate.resolve(Response.json({ data: [] }));
		await channel.client.close();
		f.api.close();
	}
});

test("real CLI channel sends no notification until MCP initialization completes", async () => {
	const f = await runtimeFixture("claude");
	const start = processIdentity(process.pid);
	if (!start) throw new Error("No identity");
	f.journal.registerBinding(
		{ pid: process.pid, processStart: start, contextKey: f.receiver.context_key, hookStart: start },
		Date.now(),
		deadline(),
	);
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [entry, "hook", "channel"],
		env: f.env,
		stderr: "pipe",
	});
	const messages: unknown[] = [];
	transport.onmessage = (message) => {
		messages.push(message);
	};
	try {
		await transport.start();
		await transport.send({
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } },
		});
		await until(() => messages.length === 1);
		await Bun.sleep(TICK_IDLE_MS + 100);
		expect(messages).toHaveLength(1);
		expect(f.journal.connection(f.receiver.id, deadline())).toBeNull();
		await transport.send({ jsonrpc: "2.0", method: "notifications/initialized" });
		await until(() => messages.length === 2);
		expect(messages[1]).toMatchObject({ method: "notifications/claude/channel" });
	} finally {
		await transport.close();
		f.api.close();
	}
});

for (const shutdown of [false, true]) {
	test(`real channel ${shutdown ? "terminates" : "drains"} a pending transport write before releasing ownership`, async () => {
		const f = await runtimeFixture("claude");
		const start = processIdentity(process.pid);
		if (!start) throw new Error("No identity");
		f.journal.registerBinding(
			{ pid: process.pid, processStart: start, contextKey: f.receiver.context_key, hookStart: start },
			Date.now(),
			deadline(),
		);
		const gate = join(f.configDir, "write-gate");
		const channel = await connectChannel(
			{ ...f.env, YELLO_TEST_WRITE_GATE: gate },
			join(import.meta.dir, "fixtures/channel-backpressure.ts"),
		);
		try {
			await until(() => existsSync(`${gate}.pending`));
			const lock = f.journal.endpointLock(f.receiver.endpoint_key, deadline());
			expect(lock).not.toBeNull();
			f.journal.registerBinding(
				{
					pid: process.pid,
					processStart: start,
					contextKey: "claude:replacement",
					hookStart: start.replace(/\d+$/, (value) => String(BigInt(value) + 1n)),
				},
				Date.now(),
				deadline(),
			);
			await Bun.sleep(TICK_IDLE_MS * 2);
			expect(f.journal.endpointLock(f.receiver.endpoint_key, deadline())?.owner).toBe(lock?.owner);
			expect(channel.events).toEqual([]);
			if (shutdown) {
				await channel.client.close();
				expect(channel.events).toEqual([]);
			} else {
				writeFileSync(gate, "release");
				await until(() => channel.events.length === 1);
			}
			await until(() => f.journal.endpointLock(f.receiver.endpoint_key, deadline()) === null);
		} finally {
			writeFileSync(gate, "release");
			await channel.client.close();
			f.api.close();
		}
	});
}

test("channel never adopts a reused parent PID with a new process start", () => {
	const f = fixture();
	const identity = spyOn(processIdentityModule, "processIdentity").mockReturnValue("captured-start");
	const outcome = spyOn(processIdentityModule, "processOutcome").mockReturnValue("alive");
	const lookup = spyOn(f.journal, "binding").mockReturnValue({
		pid: process.ppid,
		process_start: "captured-start",
		context_key: "claude:one",
		binding_revision: 1,
		registered_by_start: "1",
		registered_at: 1,
	});
	try {
		const binding = new ChannelBinding(f.journal);
		expect(binding.capture(deadline()).process_start).toBe("captured-start");
		identity.mockReturnValue("replacement-start");
		outcome.mockReturnValue("dead");
		expect(() => binding.capture(deadline())).toThrow(expect.objectContaining({ code: "channel_unbound" }));
		expect(identity).toHaveBeenCalledTimes(1);
		expect(lookup).toHaveBeenCalledTimes(1);
		expect(outcome.mock.calls.at(-1)).toEqual([process.ppid, "captured-start"]);
	} finally {
		lookup.mockRestore();
		outcome.mockRestore();
		identity.mockRestore();
	}
});
