import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODEX_RPC_TIMEOUT_MS, MAX_CODEX_RESPONSE_BYTES } from "./constants";
import { DeliveryFailure } from "./errors";

export class CodexRpcError extends DeliveryFailure {
	constructor(
		readonly rpcCode: number,
		message: string,
	) {
		super(message, "codex_rpc_error", rpcCode === -32001 ? "retry" : "stop");
	}
}
type Waiting = { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> };
export interface CodexConnection {
	readonly serverVersion?: string;
	request<T>(method: string, params: unknown): Promise<T>;
	close(): void;
}

/** Only connects to an existing app server. Never starts a model or another server. */
export class CodexRpc implements CodexConnection {
	serverVersion?: string;
	private readonly pending = new Map<number, Waiting>();
	private sequence = 0;
	private closed = false;
	private removeAbortListener?: () => void;
	private constructor(
		private readonly socket: WebSocket,
		private readonly timeoutMs: number,
	) {}

	static async connect(
		path: string,
		notify: (method: string, params: unknown) => void,
		disconnected: () => void,
		timeoutMs = CODEX_RPC_TIMEOUT_MS,
		signal?: AbortSignal,
	) {
		// A private alias avoids Bun interpreting %, #, or ? in a Unix socket path as URL syntax.
		const directory = await mkdtemp(join(tmpdir(), "yello-codex-"));
		const alias = join(directory, "control.sock");
		let rpc: CodexRpc | undefined;
		try {
			signal?.throwIfAborted();
			await symlink(path, alias);
			// Bun's Unix transport option is absent from the bundled DOM declaration.
			const UnixWebSocket = WebSocket as unknown as {
				new (url: string, options: { perMessageDeflate: boolean }): WebSocket;
			};
			const socket = new UnixWebSocket(`ws+unix://${alias}`, { perMessageDeflate: false });
			rpc = new CodexRpc(socket, timeoutMs);
			const connection = rpc;
			const cancel = () => connection.close();
			signal?.addEventListener("abort", cancel, { once: true });
			rpc.removeAbortListener = () => signal?.removeEventListener("abort", cancel);
			if (signal?.aborted) {
				cancel();
				signal.throwIfAborted();
			}
			socket.addEventListener("message", (event) => connection.receive(event.data, notify));
			socket.addEventListener("close", () => {
				connection.fail();
				disconnected();
			});
			socket.addEventListener("error", () => connection.fail());
			await new Promise<void>((resolve, reject) => {
				const timer = setTimeout(() => finish(new Error("Codex connection timed out")), timeoutMs);
				const finish = (error?: Error) => {
					clearTimeout(timer);
					socket.removeEventListener("open", opened);
					socket.removeEventListener("close", failed);
					socket.removeEventListener("error", failed);
					signal?.removeEventListener("abort", cancelled);
					error ? reject(error) : resolve();
				};
				const opened = () => finish();
				const failed = () => finish(new Error("Codex socket unavailable"));
				const cancelled = () => finish(new Error("Codex connection cancelled"));
				socket.addEventListener("open", opened);
				socket.addEventListener("close", failed);
				socket.addEventListener("error", failed);
				signal?.addEventListener("abort", cancelled, { once: true });
				if (signal?.aborted) cancelled();
			});
			const initialization = await rpc.request<{ userAgent?: string }>("initialize", {
				clientInfo: { name: "yello_delivery", version: "0.2.0" },
				capabilities: { experimentalApi: true },
			});
			rpc.serverVersion = initialization.userAgent?.match(/(?:^|\/|\s)(\d+\.\d+\.\d+)(?:\s|$)/)?.[1];
			socket.send(JSON.stringify({ jsonrpc: "2.0", method: "initialized" }));
			return rpc;
		} catch (error) {
			rpc?.close();
			if (error instanceof CodexRpcError) throw error;
			throw new DeliveryFailure("Could not connect to the existing Codex app server.", "codex_unavailable", "retry");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}

	request<T>(method: string, params: unknown): Promise<T> {
		if (this.closed)
			return Promise.reject(new DeliveryFailure("Codex connection closed.", "codex_unavailable", "retry"));
		const id = ++this.sequence;
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new DeliveryFailure(`Codex ${method} timed out.`, "codex_unavailable", "retry"));
			}, this.timeoutMs);
			this.pending.set(id, { resolve: (value) => resolve(value as T), reject, timer });
			try {
				this.socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
			} catch {
				this.fail();
			}
		});
	}

	private receive(data: unknown, notify: (method: string, params: unknown) => void) {
		if (typeof data !== "string" || Buffer.byteLength(data) > MAX_CODEX_RESPONSE_BYTES) {
			this.close();
			return;
		}
		try {
			const message = JSON.parse(data);
			// Server requests (including approvals) belong to the user's native client.
			if (typeof message.method === "string") {
				if (message.id === undefined) notify(message.method, message.params);
				return;
			}
			const waiting = this.pending.get(message.id);
			if (!waiting) return;
			this.pending.delete(message.id);
			clearTimeout(waiting.timer);
			if (message.error) waiting.reject(new CodexRpcError(message.error.code, message.error.message));
			else waiting.resolve(message.result);
		} catch {
			this.close();
		}
	}

	private fail() {
		this.closed = true;
		this.removeAbortListener?.();
		for (const waiting of this.pending.values()) {
			clearTimeout(waiting.timer);
			waiting.reject(new DeliveryFailure("Codex connection closed.", "codex_unavailable", "retry"));
		}
		this.pending.clear();
	}
	close() {
		this.fail();
		this.socket.close();
	}
}
