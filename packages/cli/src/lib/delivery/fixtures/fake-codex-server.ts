import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ServerWebSocket } from "bun";
import type { z } from "zod";
import { Requests, RpcMessage, type Thread } from "../codex-protocol";

export type CodexBehavior =
	| { kind: "result"; value: unknown }
	| { kind: "error"; code: number; message: string }
	| { kind: "raw"; text: string }
	| { kind: "close" }
	| { kind: "block" };
export function fakeCodexServer(threadId = "one") {
	// macOS Unix socket paths must remain short even when TMPDIR is long.
	const directory = mkdtempSync("/tmp/yello-codex-test-");
	const path = join(directory, "control.sock");
	const sockets = new Set<ServerWebSocket<undefined>>();
	const stages = new Map<ServerWebSocket<undefined>, "new" | "initializing" | "ready">();
	const requests: Array<z.infer<typeof RpcMessage>> = [];
	const state: {
		version: string;
		thread: z.infer<typeof Thread>;
		pages?: Array<{ data: z.infer<typeof Thread>[]; nextCursor: string | null }>;
	} = {
		version: "codex-app-server/0.153.4 (darwin)",
		thread: { id: threadId, status: { type: "idle" }, source: "cli" },
	};
	const behaviors = new Map<string, CodexBehavior[]>();
	const held: Array<{ socket: ServerWebSocket<undefined>; id: number }> = [];
	const server = Bun.serve<undefined>({
		unix: path,
		fetch(request, server) {
			// The real app server closes the handshake when permessage-deflate is offered; refuse it the same way.
			if (request.headers.get("sec-websocket-extensions")?.includes("permessage-deflate"))
				return new Response("permessage-deflate is not supported", { status: 400 });
			if (server.upgrade(request)) return;
			return new Response("WebSocket required", { status: 400 });
		},
		websocket: {
			open(socket) {
				sockets.add(socket);
				stages.set(socket, "new");
			},
			close(socket) {
				sockets.delete(socket);
				stages.delete(socket);
			},
			message(socket, data) {
				const raw = JSON.parse(String(data));
				assert.equal(Object.hasOwn(raw, ["json", "rpc"].join("")), false);
				const message = RpcMessage.parse(raw);
				requests.push(message);
				if (typeof message.id !== "number") {
					Requests.initialized.parse(message);
					assert.equal(stages.get(socket), "initializing");
					stages.set(socket, "ready");
					return;
				}
				const method = message.method;
				assert(method && Object.hasOwn(Requests, method) && method !== "initialized");
				if (method === "initialize") {
					assert.equal(stages.get(socket), "new");
					stages.set(socket, "initializing");
				} else assert.equal(stages.get(socket), "ready");
				const schema = Requests[method as keyof typeof Requests];
				schema.parse(message.params);
				const behavior = behaviors.get(method)?.shift();
				switch (behavior?.kind) {
					case "block":
						held.push({ socket, id: message.id });
						return;
					case "close":
						socket.close();
						return;
					case "raw":
						socket.send(behavior.text);
						return;
					case "error":
						socket.send(
							JSON.stringify({ id: message.id, error: { code: behavior.code, message: behavior.message } }),
						);
						return;
				}
				let result: unknown = behavior?.value;
				if (!behavior) {
					switch (method) {
						case "initialize":
							result = { userAgent: state.version };
							break;
						case "thread/list": {
							const { cursor } = Requests[method].parse(message.params);
							result = state.pages?.[Number(cursor ?? 0)] ?? { data: [state.thread], nextCursor: null };
							break;
						}
						case "thread/resume":
						case "thread/read":
							result = { thread: state.thread };
							break;
						case "turn/start":
							result = { turn: { id: `turn-${message.id}`, status: "inProgress" } };
							break;
					}
				}
				socket.send(JSON.stringify({ id: message.id, result }));
			},
		},
	});
	return {
		path,
		requests,
		state,
		behaviors,
		disconnect() {
			for (const socket of sockets) socket.close();
		},
		notify(method: string, params: unknown, id?: number | string) {
			for (const socket of sockets)
				socket.send(JSON.stringify({ method, params, ...(id === undefined ? {} : { id }) }));
		},
		release(value: unknown = { turn: { id: "released", status: "inProgress" } }) {
			for (const { socket, id } of held.splice(0)) socket.send(JSON.stringify({ id, result: value }));
		},
		close() {
			server.stop(true);
			rmSync(directory, { recursive: true, force: true });
		},
	};
}
