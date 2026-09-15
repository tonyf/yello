import { lstatSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { z } from "zod";
import {
	DESKTOP_MAX_FRAME_BYTES,
	DESKTOP_REQUEST_VERSIONS,
	DesktopInitialized,
	DesktopMessage,
	type DesktopBroadcast,
	type DesktopMethod,
	type DesktopOutgoing,
	type DesktopResponse,
} from "./codex-desktop-protocol";
import { CodexTransportError } from "./codex-rpc";
import { CODEX_RPC_TIMEOUT_MS } from "./constants";
import type { NativeCallOptions } from "./offer";

export class DesktopRequestError extends Error {}

type Pending = {
	method: DesktopMethod;
	target?: string;
	resolve: (response: DesktopResponse) => void;
	reject: (error: Error) => void;
	cleanup: () => void;
};

/** The framing limit and byte order match Desktop's IpcRouter. */
export class DesktopFrames {
	private header = Buffer.alloc(4);
	private headerBytes = 0;
	private body?: Buffer;
	private bodyBytes = 0;
	read(chunk: Buffer, receive: (body: string) => void) {
		let offset = 0;

		while (offset < chunk.length) {
			if (!this.body) {
				const count = Math.min(4 - this.headerBytes, chunk.length - offset);
				chunk.copy(this.header, this.headerBytes, offset, offset + count);
				this.headerBytes += count;
				offset += count;

				if (this.headerBytes < 4) return;
				const length = this.header.readUInt32LE();

				if (length === 0 || length > DESKTOP_MAX_FRAME_BYTES) throw new Error("Invalid desktop IPC frame length.");
				this.body = Buffer.allocUnsafe(length);
				this.headerBytes = 0;
			}

			const count = Math.min(this.body.length - this.bodyBytes, chunk.length - offset);
			chunk.copy(this.body, this.bodyBytes, offset, offset + count);
			this.bodyBytes += count;
			offset += count;

			if (this.bodyBytes === this.body.length) {
				const body = this.body.toString("utf8");
				this.body = undefined;
				this.bodyBytes = 0;
				receive(body);
			}
		}
	}
}

export function desktopFrame(value: string) {
	const body = Buffer.from(value);

	if (body.length === 0 || body.length > DESKTOP_MAX_FRAME_BYTES) throw new Error("Invalid desktop IPC frame length.");
	const frame = Buffer.allocUnsafe(4 + body.length);
	frame.writeUInt32LE(body.length);
	body.copy(frame, 4);

	return frame;
}

export class CodexDesktopRpc {
	private closed = false;
	private clientId = "initializing-client";
	private readonly pending = new Map<string, Pending>();
	private readonly frames = new DesktopFrames();
	private constructor(
		private readonly socket: Socket,
		private readonly notify: (message: DesktopBroadcast) => void,
		private readonly disconnected: (error: CodexTransportError) => void,
		private readonly timeoutMs: number,
	) {
		socket.on("data", (chunk) => {
			try {
				this.frames.read(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk), (body) => this.receive(body));
			} catch {
				this.fail("Invalid desktop IPC message.", "codex_protocol_error");
			}
		});
		socket.on("error", () => this.fail("Desktop IPC socket failed.", "codex_unavailable"));
		socket.on("close", () => this.fail("Desktop IPC connection closed.", "codex_unavailable"));
	}

	static async connect(
		path: string,
		notify: (message: DesktopBroadcast) => void,
		disconnected: (error: CodexTransportError) => void,
		options: NativeCallOptions = {},
		timeoutMs = CODEX_RPC_TIMEOUT_MS,
	) {
		assertDesktopSocket(path);
		const socket = createConnection(path);
		const rpc = new CodexDesktopRpc(socket, notify, disconnected, timeoutMs);

		try {
			await rpc.open(options);
			const response = await rpc.request("initialize", { clientType: "yello" }, undefined, options);
			rpc.clientId = DesktopInitialized.parse(response.result).clientId;

			return rpc;
		} catch (cause) {
			rpc.close();
			throw cause instanceof CodexTransportError
				? cause
				: new CodexTransportError("Could not initialize desktop IPC.", "codex_unavailable", false);
		}
	}
	private open(options: NativeCallOptions) {
		return new Promise<void>((resolve, reject) => {
			const finish = (error?: Error) => {
				clearTimeout(timer);
				options.signal?.removeEventListener("abort", failed);
				this.socket.off("connect", opened).off("close", failed).off("error", failed);

				if (error) reject(error);
				else resolve();
			};

			const opened = () => finish();
			const failed = () => finish(new CodexTransportError("Desktop IPC unavailable.", "codex_unavailable", false));
			const timer = setTimeout(failed, this.remaining(options));
			options.signal?.addEventListener("abort", failed, { once: true });
			this.socket.once("connect", opened).once("close", failed).once("error", failed);

			if (options.signal?.aborted || this.closed) failed();
		});
	}
	private remaining(options: NativeCallOptions) {
		return Math.max(0, Math.min(this.timeoutMs, (options.deadline ?? Infinity) - performance.now()));
	}

	request(
		method: DesktopMethod,
		params: z.infer<ReturnType<typeof z.json>>,
		target?: string,
		options: NativeCallOptions = {},
	) {
		if (this.closed || options.signal?.aborted || this.remaining(options) === 0)
			return Promise.reject(new CodexTransportError("Desktop request was not written.", "codex_unavailable", false));
		const requestId = crypto.randomUUID();

		return new Promise<DesktopResponse>((resolve, reject) => {
			const failed = () => {
				this.pending.delete(requestId);
				cleanup();
				reject(new CodexTransportError("Desktop request outcome is unknown.", "request_timeout", true));
			};

			const timer = setTimeout(failed, this.remaining(options));

			const cleanup = () => {
				clearTimeout(timer);
				options.signal?.removeEventListener("abort", failed);
			};

			options.signal?.addEventListener("abort", failed, { once: true });
			this.pending.set(requestId, { method, target, resolve, reject, cleanup });

			try {
				this.write({
					type: "request",
					requestId,
					sourceClientId: this.clientId,
					method,
					version: DESKTOP_REQUEST_VERSIONS[method],
					params,
					targetClientId: target,
					hostId: method.startsWith("thread-follower-") ? "local" : undefined,
					timeoutMs: this.remaining(options),
				});
			} catch {
				this.pending.delete(requestId);
				cleanup();
				reject(new CodexTransportError("Desktop request was not written.", "codex_unavailable", false));
			}
		});
	}
	follow(conversationId: string, ownerId: string, following: boolean) {
		this.write({
			type: "broadcast",
			method: "thread-stream-following-changed",
			version: 1,
			sourceClientId: this.clientId,
			targetClientIds: [ownerId],
			params: { conversationId, hostId: "local", following },
		});
	}
	private write(message: DesktopOutgoing) {
		if (this.closed) throw new Error("Desktop IPC is closed.");
		this.socket.write(desktopFrame(JSON.stringify(message)));
	}
	private receive(body: string) {
		const message = DesktopMessage.parse(JSON.parse(body));

		if (message.type === "client-discovery-request") {
			this.write({
				type: "client-discovery-response",
				requestId: message.requestId,
				response: { canHandle: false },
			});

			return;
		}

		if (message.type === "broadcast") {
			if (message.targetClientIds == null || message.targetClientIds.includes(this.clientId)) this.notify(message);

			return;
		}

		const pending = this.pending.get(message.requestId);

		if (!pending) return;
		this.pending.delete(message.requestId);
		pending.cleanup();

		if (message.resultType === "error")
			pending.reject(new DesktopRequestError(message.error ?? "error-handling-request"));
		else if (message.method !== pending.method || (pending.target && message.handledByClientId !== pending.target))
			pending.reject(
				new CodexTransportError("Desktop response does not match its request.", "codex_protocol_error", true),
			);
		else pending.resolve(message);
	}
	private fail(message: string, code: "codex_unavailable" | "codex_protocol_error") {
		if (this.closed) return;
		this.close();
		this.disconnected(new CodexTransportError(message, code, true));
	}
	close() {
		this.closed = true;

		for (const pending of this.pending.values()) {
			pending.cleanup();
			pending.reject(
				new CodexTransportError("Desktop connection closed after dispatch.", "codex_unavailable", true),
			);
		}

		this.pending.clear();
		this.socket.destroy();
	}
}

function assertDesktopSocket(path: string) {
	try {
		const stat = lstatSync(path);

		if (stat.isSocket() && (stat.mode & 0o077) === 0 && process.getuid?.() === stat.uid) return;
	} catch {
		throw new CodexTransportError("Desktop IPC socket unavailable.", "codex_unavailable", false);
	}

	throw new CodexTransportError(
		"Desktop IPC must be a private socket owned by this user.",
		"codex_protocol_error",
		false,
	);
}
