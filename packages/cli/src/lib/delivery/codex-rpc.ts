import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_VERSION } from "@/lib/version";
import { CODEX_MAX_MESSAGE_BYTES, CODEX_RPC_TIMEOUT_MS } from "./constants";
import { DeliveryFailure } from "./errors";

/** -32001 is the app server's documented "overloaded; retry later" code. Other RPC errors are definitive. */
export class CodexRpcError extends DeliveryFailure {
	constructor(
		readonly rpcCode: number,
		message: string,
	) {
		super(message, "codex_rpc_error", rpcCode === -32001 ? "retry" : "stop");
	}
}
const unavailable = (message: string) => new DeliveryFailure(message, "codex_unavailable", "retry");

type Waiting = { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> };
export type Notify = (method: string, params: unknown) => void;
export interface CodexConnection {
	readonly serverVersion?: string;
	request<T>(method: string, params: unknown): Promise<T>;
	close(): void;
}

/** JSON-RPC over the app server's Unix control socket. Only connects to an existing server. */
export class CodexRpc implements CodexConnection {
	serverVersion?: string;
	private readonly pending = new Map<number, Waiting>();
	private sequence = 0;
	private closed = false;
	private constructor(
		private readonly socket: WebSocket,
		private readonly timeoutMs: number,
	) {}

	static async connect(path: string, notify: Notify, disconnected: () => void, timeoutMs = CODEX_RPC_TIMEOUT_MS) {
		// A private alias keeps %, #, and ? in a socket path from being parsed as URL syntax.
		const directory = await mkdtemp(join(tmpdir(), "yello-codex-"));
		const alias = join(directory, "control.sock");
		let rpc: CodexRpc | undefined;
		try {
			await symlink(path, alias);
			// Bun supports this overload, but TypeScript selects the narrower DOM constructor.
			const UnixWebSocket = WebSocket as typeof WebSocket & {
				new (url: string, options: Bun.WebSocketOptions): WebSocket;
			};
			const socket = new UnixWebSocket(`ws+unix://${alias}`, { perMessageDeflate: false });
			const connection = new CodexRpc(socket, timeoutMs);
			rpc = connection;
			socket.addEventListener("message", (event) => connection.receive(event.data, notify));
			socket.addEventListener("close", () => {
				connection.fail();
				disconnected();
			});
			socket.addEventListener("error", () => connection.fail());
			await new Promise<void>((resolve, reject) => {
				const timer = setTimeout(() => finish(unavailable("Codex connection timed out.")), timeoutMs);
				const finish = (error?: Error) => {
					clearTimeout(timer);
					socket.removeEventListener("open", opened);
					socket.removeEventListener("close", failed);
					socket.removeEventListener("error", failed);
					error ? reject(error) : resolve();
				};
				const opened = () => finish();
				const failed = () => finish(unavailable("Codex socket unavailable."));
				socket.addEventListener("open", opened);
				socket.addEventListener("close", failed);
				socket.addEventListener("error", failed);
			});
			const initialization = await rpc.request<{ userAgent?: string }>("initialize", {
				clientInfo: { name: "yello_delivery", title: "Yello delivery", version: CLI_VERSION },
				capabilities: { experimentalApi: true },
			});
			rpc.serverVersion = initialization.userAgent?.match(/(?:^|\/|\s)(\d+\.\d+\.\d+)(?:\s|$)/)?.[1];
			socket.send(JSON.stringify({ jsonrpc: "2.0", method: "initialized" }));
			return rpc;
		} catch (error) {
			rpc?.close();
			throw error instanceof DeliveryFailure
				? error
				: unavailable("Could not connect to the existing Codex app server.");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}

	request<T>(method: string, params: unknown): Promise<T> {
		if (this.closed) return Promise.reject(unavailable("Codex connection closed."));
		const id = ++this.sequence;
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(unavailable(`Codex ${method} timed out.`));
			}, this.timeoutMs);
			this.pending.set(id, { resolve: (value) => resolve(value as T), reject, timer });
			try {
				this.socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
			} catch {
				this.fail();
			}
		});
	}

	private receive(data: unknown, notify: Notify) {
		if (typeof data !== "string" || Buffer.byteLength(data) > CODEX_MAX_MESSAGE_BYTES) return this.close();
		try {
			const message = JSON.parse(data);
			// Server requests (including approvals) belong to the user's native client; only notifications are read.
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
		for (const waiting of this.pending.values()) {
			clearTimeout(waiting.timer);
			waiting.reject(unavailable("Codex connection closed."));
		}
		this.pending.clear();
	}
	close() {
		this.fail();
		this.socket.close();
	}
}
