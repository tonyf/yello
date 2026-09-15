import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { z } from "zod";
import type { DesktopState } from "../codex-desktop-protocol";

const Message = z.object({
	type: z.string(),
	requestId: z.string().optional(),
	method: z.string().optional(),
	version: z.number().optional(),
	sourceClientId: z.string().optional(),
	hostId: z.string().optional(),
	targetClientId: z.string().optional(),
	targetClientIds: z.array(z.string()).optional(),
	params: z.record(z.string(), z.json()).optional(),
	response: z.json().optional(),
});

export type DesktopBehavior =
	| { kind: "result"; value: unknown; owner?: string }
	| { kind: "error"; message: string }
	| { kind: "raw"; text: string }
	| { kind: "close" }
	| { kind: "block" };

// The fixture uses an independent framing implementation and captured desktop envelope shapes.
export async function fakeCodexDesktop(threadId = "one", socketPath?: string) {
	const directory = mkdtempSync("/tmp/yello-desktop-test-");
	const path = socketPath ?? join(directory, "ipc.sock");
	const sockets = new Set<Socket>();
	const requests: z.infer<typeof Message>[] = [];
	const behaviors = new Map<string, DesktopBehavior[]>();

	const state: {
		owner: string;
		revision: number;
		streamVersion: number;
		snapshots: boolean;
		thread: z.infer<typeof DesktopState>;
	} = {
		owner: "desktop-window",
		revision: 0,
		streamVersion: 11,
		snapshots: true,
		thread: {
			id: threadId,
			hostId: "local",
			parentThreadId: null,
			source: "vscode",
			threadSource: "vscode",
			cwd: "/workspace",
			threadRuntimeStatus: { type: "idle" },
		},
	};

	const write = (socket: Socket, value: unknown) => {
		const body = Buffer.from(JSON.stringify(value));
		const header = Buffer.alloc(4);
		header.writeUInt32LE(body.length);
		socket.write(Buffer.concat([header, body]));
	};

	const broadcast = (
		method: string,
		params: unknown,
		sourceClientId = state.owner,
		version = 11,
		targetClientIds?: string[],
	) => {
		for (const socket of sockets)
			write(socket, { type: "broadcast", method, params, sourceClientId, version, targetClientIds });
	};

	const snapshot = (revision = state.revision) =>
		broadcast(
			"thread-stream-state-changed",
			{
				conversationId: threadId,
				hostId: "local",
				change: { type: "snapshot", revision, conversationState: state.thread },
			},
			state.owner,
			state.streamVersion,
		);

	const respond = (socket: Socket, message: z.infer<typeof Message>) => {
		requests.push(message);

		if (message.type === "broadcast") {
			if (message.params?.following && state.snapshots) snapshot();

			return;
		}

		if (message.type !== "request") return;

		const envelope = {
			type: "response",
			requestId: message.requestId,
			method: message.method,
			handledByClientId: state.owner,
		};

		const behavior = behaviors.get(message.method ?? "")?.shift();

		switch (behavior?.kind) {
			case "block":
				return;
			case "close":
				socket.destroy();

				return;
			case "raw": {
				const header = Buffer.alloc(4);
				header.writeUInt32LE(Buffer.byteLength(behavior.text));
				socket.write(Buffer.concat([header, Buffer.from(behavior.text)]));

				return;
			}

			case "error":
				write(socket, { ...envelope, resultType: "error", error: behavior.message });

				return;
			case "result":
				write(socket, {
					...envelope,
					handledByClientId: behavior.owner ?? state.owner,
					resultType: "success",
					result: behavior.value,
				});

				return;
		}

		let result: unknown;

		switch (message.method) {
			case "initialize":
				result = { clientId: "yello-client" };
				break;
			case "thread-owner-discovery":
				if (message.params?.conversationId !== threadId || message.params.hostId !== "local") {
					write(socket, { ...envelope, resultType: "error", error: "no-client-found" });

					return;
				}

				result = { supportsUntrustedAppInput: true };
				break;
			case "thread-follower-start-turn":
				result = { result: { turn: { id: "new-turn" } } };
				break;
			case "thread-follower-steer-turn":
				result = { result: { turnId: "active-turn" } };
				break;
		}

		write(socket, { ...envelope, resultType: "success", result });
	};

	const server = createServer((socket) => {
		sockets.add(socket);
		let buffer = Buffer.alloc(0);
		socket.on("close", () => sockets.delete(socket));
		socket.on("data", (chunk) => {
			buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);

			while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE()) {
				const length = buffer.readUInt32LE();
				const message = Message.parse(JSON.parse(buffer.subarray(4, length + 4).toString()));
				buffer = buffer.subarray(length + 4);
				respond(socket, message);
			}
		});
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(path, resolve);
	});
	chmodSync(path, 0o600);

	return {
		path,
		state,
		requests,
		behaviors,
		broadcast,
		snapshot,
		rename(title: string | null | undefined, baseRevision = state.revision) {
			state.thread.title = title;
			state.revision++;
			broadcast("thread-stream-state-changed", {
				conversationId: threadId,
				hostId: "local",
				change: {
					type: "patches",
					baseRevision,
					revision: state.revision,
					patches: [{ op: title === undefined ? "remove" : "replace", path: ["title"], value: title }],
				},
			});
		},
		patch(paths: Array<Array<string | number>>, baseRevision = state.revision) {
			state.revision++;
			broadcast("thread-stream-state-changed", {
				conversationId: threadId,
				hostId: "local",
				change: {
					type: "patches",
					baseRevision,
					revision: state.revision,
					patches: paths.map((path) => ({ op: "replace", path, value: null })),
				},
			});
		},
		discover() {
			for (const socket of sockets) write(socket, { type: "client-discovery-request", requestId: "discover" });
		},
		async close() {
			for (const socket of sockets) socket.destroy();
			await new Promise<void>((resolve) => server.close(() => resolve()));
			rmSync(directory, { recursive: true, force: true });
		},
	};
}
