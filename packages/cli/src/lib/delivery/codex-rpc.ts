import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { CLI_VERSION } from "@/lib/version";
import {
	type Method,
	type Params,
	Notification,
	type Notify,
	Requests,
	type Result,
	Results,
	RpcMessage,
} from "./codex-protocol";
import { CODEX_MAX_MESSAGE_BYTES, CODEX_RPC_TIMEOUT_MS } from "./constants";
import { DeliveryFailure } from "./errors";
import type { NativeCallOptions } from "./offer";

export class CodexRpcError extends Error {
	constructor(
		readonly rpcCode: number,
		message: string,
	) {
		super(message);
	}
}

export class CodexTransportError extends DeliveryFailure {
	constructor(
		message: string,
		code: "codex_unavailable" | "codex_protocol_error" | "request_timeout",
		readonly written: boolean,
	) {
		super(message, code, code === "codex_protocol_error" ? "stop" : "retry");
	}
}

type Waiting = {
	method: Method;
	resolve(value: Result<Method>): void;
	reject(error: Error): void;
	timer: ReturnType<typeof setTimeout>;
	cleanup(): void;
};

export interface CodexConnection {
	readonly serverVersion?: string;
	request<M extends Method>(method: M, params: Params<M>, options?: NativeCallOptions): Promise<Result<M>>;
	close(): void;
}

export class CodexRpc implements CodexConnection {
	serverVersion?: string;
	private readonly pending = new Map<number, Waiting>();
	private sequence = 0;
	private closed = false;
	private constructor(
		private readonly socket: WebSocket,
		private readonly timeoutMs: number,
		private readonly disconnected: (failure: DeliveryFailure) => void,
	) {}

	static async connect(
		path: string,
		notify: Notify,
		disconnected: (failure: DeliveryFailure) => void,
		timeoutMs = CODEX_RPC_TIMEOUT_MS,
		options: NativeCallOptions = {},
	) {
		const target = resolve(path);
		const directory = await mkdtemp(join(tmpdir(), "yello-codex-"));
		let rpc: CodexRpc | undefined;

		try {
			// A safe alias prevents %, # and ? in the socket path from being interpreted as URL syntax.
			const alias = join(directory, "control.sock");
			await symlink(target, alias);

			// SAFETY: This CLI runs on Bun, whose WebSocket constructor supports perMessageDeflate; DOM types omit that overload.
			const BunWebSocket = WebSocket as typeof WebSocket & {
				new (url: string, options: Bun.WebSocketOptions): WebSocket;
			};

			const socket = new BunWebSocket(`ws+unix://${alias}`, { perMessageDeflate: false });

			const connection = new CodexRpc(socket, timeoutMs, disconnected);
			rpc = connection;
			socket.addEventListener("message", (event) => connection.receive(event.data, notify));
			socket.addEventListener("close", () => {
				connection.fail("Codex connection closed.", "codex_unavailable");
			});
			socket.addEventListener("error", () => connection.fail("Codex socket failed.", "codex_unavailable"));
			await new Promise<void>((resolve, reject) => {
				const finish = (error?: Error) => {
					clearTimeout(timer);
					options.signal?.removeEventListener("abort", failed);
					socket.removeEventListener("open", opened);
					socket.removeEventListener("close", failed);
					socket.removeEventListener("error", failed);

					if (error) reject(error);
					else resolve();
				};

				const opened = () => finish();

				const failed = () =>
					finish(new CodexTransportError("Codex socket unavailable.", "codex_unavailable", false));

				const timer = setTimeout(
					failed,
					Math.max(0, Math.min(timeoutMs, (options.deadline ?? Infinity) - performance.now())),
				);

				options.signal?.addEventListener("abort", failed, { once: true });

				socket.addEventListener("open", opened);
				socket.addEventListener("close", failed);
				socket.addEventListener("error", failed);

				if (options.signal?.aborted) failed();
			});

			const initialization = await connection.request(
				"initialize",
				{
					clientInfo: { name: "yello", title: "Yello", version: CLI_VERSION },
					capabilities: { experimentalApi: true },
				},
				options,
			);

			connection.serverVersion = initialization.userAgent.match(/\d+\.\d+\.\d+/)?.[0];
			socket.send(JSON.stringify(Requests.initialized.parse({ method: "initialized" })));

			return connection;
		} catch (error) {
			rpc?.close();
			throw error instanceof DeliveryFailure
				? error
				: new CodexTransportError("Could not connect to the Codex app server.", "codex_unavailable", false);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}

	async request<M extends Method>(method: M, params: Params<M>, options: NativeCallOptions = {}): Promise<Result<M>> {
		if (this.closed || options.signal?.aborted)
			throw new CodexTransportError("Codex connection closed.", "codex_unavailable", false);

		if (options.deadline !== undefined && options.deadline <= performance.now())
			throw new CodexTransportError("Codex request deadline expired.", "request_timeout", false);
		const checked = Requests[method].safeParse(params);

		if (!checked.success) throw new CodexTransportError("Invalid Codex request.", "codex_protocol_error", false);
		const id = ++this.sequence;

		const value = await new Promise<Result<Method>>((resolve, reject) => {
			const cancel = () => {
				this.pending.delete(id);
				clearTimeout(timer);
				options.signal?.removeEventListener("abort", cancel);
				reject(new CodexTransportError("Codex request cancelled.", "codex_unavailable", true));
			};

			const timer = setTimeout(
				() => {
					this.pending.delete(id);
					options.signal?.removeEventListener("abort", cancel);
					reject(new CodexTransportError("Codex request timed out.", "request_timeout", true));
				},
				Math.max(0, Math.min(this.timeoutMs, (options.deadline ?? Infinity) - performance.now())),
			);

			this.pending.set(id, {
				method,
				resolve,
				reject,
				timer,
				cleanup: () => options.signal?.removeEventListener("abort", cancel),
			});
			options.signal?.addEventListener("abort", cancel, { once: true });

			try {
				this.socket.send(JSON.stringify({ id, method, params: checked.data }));
			} catch {
				this.pending.delete(id);
				clearTimeout(timer);
				options.signal?.removeEventListener("abort", cancel);
				reject(new CodexTransportError("Codex request was not written.", "codex_unavailable", false));
			}
		});

		// SAFETY: receive validates with Results[waiting.method]; the pending ID preserves the request method M.
		return value as Result<M>;
	}

	// oxlint-disable-next-line anti-slop/no-unknown-parameters -- WebSocket message boundary; text and RPC schemas validate it below.
	private receive(data: unknown, notify: Notify) {
		const text = z.string().safeParse(data);

		if (!text.success || Buffer.byteLength(text.data) > CODEX_MAX_MESSAGE_BYTES) {
			this.fail("Invalid or oversized Codex message.", "codex_protocol_error");
			this.socket.close();

			return;
		}

		try {
			const {
				method,
				id,
				params,
				error: messageError,
				result: messageResult,
			} = RpcMessage.parse(JSON.parse(text.data));

			// Approvals belong to the native client. This connection stays silent.
			if (method !== undefined) {
				if (id !== undefined) return;

				if (["thread/archived", "thread/closed", "thread/status/changed", "thread/name/updated"].includes(method))
					notify(Notification.parse({ method, params }));

				return;
			}

			const responseId = z.number().parse(id);
			const waiting = this.pending.get(responseId);

			if (!waiting) return;

			if ((messageError !== undefined) === (messageResult !== undefined)) throw new Error("Invalid response union");

			if (messageError) {
				this.pending.delete(responseId);
				clearTimeout(waiting.timer);
				waiting.cleanup();
				const { code, message } = messageError;
				waiting.reject(
					waiting.method !== "turn/start" && code === -32001
						? new DeliveryFailure(message, "-32001", "retry")
						: new CodexRpcError(code, message),
				);

				return;
			}

			const result = Results[waiting.method].parse(messageResult);
			this.pending.delete(responseId);
			clearTimeout(waiting.timer);
			waiting.cleanup();
			waiting.resolve(result);
		} catch {
			this.fail("Malformed Codex response.", "codex_protocol_error");
			this.socket.close();
		}
	}

	private fail(message: string, code: "codex_unavailable" | "codex_protocol_error") {
		if (this.closed) return;

		this.closed = true;

		for (const waiting of this.pending.values()) {
			clearTimeout(waiting.timer);
			waiting.cleanup();
			waiting.reject(new CodexTransportError(message, code, true));
		}

		this.pending.clear();
		this.disconnected(new DeliveryFailure(message, code, code === "codex_protocol_error" ? "stop" : "retry"));
	}
	close() {
		this.fail("Codex connection closed.", "codex_unavailable");
		this.socket.close();
	}
}
