import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexClient } from "../src/lib/codex/client";

// Uses a private Unix WebSocket protocol fixture. No account,
// desktop task, model turn, or real Codex app-server is started.
test("Codex adapter speaks JSON-RPC over an explicit Unix socket", async () => {
	const directory = mkdtempSync(join(tmpdir(), "yello-codex-proxy-"));
	const socket = join(directory, "control #?%:.sock");
	const requests: string[] = [];
	let approvalAnswered = false;
	const task = { id: "fixture-task", name: "Review the launch", cwd: "/fixture", status: { type: "idle" }, turns: [] };
	const server = Bun.serve({
		unix: socket,
		fetch(request, server) {
			if (request.headers.has("sec-websocket-extensions"))
				return new Response("compression unsupported", { status: 400 });
			if (server.upgrade(request)) return;
			return new Response("upgrade required", { status: 400 });
		},
		websocket: {
			message(ws, raw) {
				const message = JSON.parse(String(raw));
				if (message.id === "approval-fixture" && !message.method) {
					approvalAnswered = true;
					return;
				}
				requests.push(message.method);
				if (message.method === "initialized") {
					ws.send(
						JSON.stringify({
							id: "approval-fixture",
							method: "item/commandExecution/requestApproval",
							params: { threadId: task.id, reason: "Fixture only" },
						}),
					);
					return;
				}
				const result =
					message.method === "initialize"
						? { userAgent: "fixture" }
						: message.method === "thread/list"
							? {
									data: message.params.sourceKinds?.includes("subAgentThreadSpawn") ? [task] : [],
									nextCursor: null,
								}
							: { thread: task };
				ws.send(JSON.stringify({ id: message.id, result }));
			},
		},
	});
	const client = new CodexClient(socket, { timeoutMs: 3000 });
	let attention = false;
	client.listeners.add((message) => {
		if (message.method?.endsWith("requestApproval")) attention = true;
	});
	try {
		await client.initialize();
		await client.assertNotArchived(task.id);
		expect((await client.readTask(task.id)).name).toBe(task.name);
		expect(requests).toEqual(["initialize", "initialized", "thread/list", "thread/read"]);
		expect(attention).toBe(true);
		expect(approvalAnswered).toBe(false);
	} finally {
		client.close();
		await server.stop(true);
		rmSync(directory, { recursive: true, force: true });
	}
}, 10_000);
