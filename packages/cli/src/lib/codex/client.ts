import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { CliError } from "@/lib/json-output";

export type CodexTask = {
	id: string;
	name: string | null;
	cwd: string;
	status: { type: "idle" | "active" | "notLoaded" | "systemError"; activeFlags?: string[] };
	turns?: Array<{ id: string; status: string; items: Array<Record<string, unknown>> }>;
};
type RpcMessage = {
	id?: number | string;
	method?: string;
	params?: Record<string, unknown>;
	result?: unknown;
	error?: { code: number; message: string };
};

export class CodexRpcError extends CliError {
	constructor(
		readonly rpcCode: number,
		message: string,
	) {
		super(message, "codex_rpc_error");
	}
}

export function codexSocket(value?: string) {
	const socket =
		value ??
		join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "app-server-control", "app-server-control.sock");
	if (!isAbsolute(socket) || socket.includes("\0"))
		throw new CliError("Use an absolute path to the existing Codex control socket.", "invalid_arguments");
	return socket;
}

/** A thin versioned JSON-RPC adapter. It never launches an app-server. */
export class CodexClient {
	private readonly socket: WebSocket;
	private socketAlias?: string;
	private readonly ready: Promise<void>;
	private nextId = 0;
	private closed = false;
	private readonly pending = new Map<
		number,
		{ resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
	>();
	readonly listeners = new Set<(message: RpcMessage) => void>();

	constructor(socket: string, options: { timeoutMs?: number } = {}) {
		this.timeoutMs = options.timeoutMs ?? 15_000;
		let path = codexSocket(socket);
		// Bun 1.4 does not percent-decode ws+unix paths. A private symlink keeps
		// URL-significant characters literal without changing the target socket.
		if (path.split("/").map(encodeURIComponent).join("/") !== path || path.includes(":")) {
			this.socketAlias = mkdtempSync("/tmp/yello-codex-");
			try {
				const alias = join(this.socketAlias, "control.sock");
				symlinkSync(path, alias);
				path = alias;
			} catch (error) {
				this.removeSocketAlias();
				throw error;
			}
		}
		// Bun supports this option at runtime; the bundled DOM declaration omits it.
		// Codex's Unix transport rejects compression extension negotiation.
		const UnixWebSocket = WebSocket as typeof WebSocket & {
			new (url: string, options: { perMessageDeflate: false }): WebSocket;
		};
		try {
			this.socket = new UnixWebSocket(`ws+unix://${path}`, { perMessageDeflate: false });
		} catch (error) {
			this.removeSocketAlias();
			throw error;
		}
		this.ready = new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				reject(unavailable());
				this.close();
			}, this.timeoutMs);
			this.socket.addEventListener(
				"open",
				() => {
					clearTimeout(timer);
					this.removeSocketAlias();
					resolve();
				},
				{ once: true },
			);
			const failed = () => {
				clearTimeout(timer);
				reject(unavailable());
			};
			this.socket.addEventListener("error", failed, { once: true });
			this.socket.addEventListener("close", failed, { once: true });
		});
		// A rejected connect must remain handled even when the caller cancels
		// before initialize. Requests still observe the original rejection.
		void this.ready.catch(() => {});
		this.socket.addEventListener("message", (event) => this.receive(String(event.data)));
		this.socket.addEventListener("error", () => this.fail());
		this.socket.addEventListener("close", () => this.fail());
	}
	private readonly timeoutMs: number;

	async initialize() {
		await this.request("initialize", {
			clientInfo: { name: "yello", title: "Yello wakeups", version: "1" },
			capabilities: { experimentalApi: false },
		});
		this.write({ method: "initialized" });
	}

	async request<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
		await this.ready;
		if (this.closed) return Promise.reject(unavailable());
		const id = ++this.nextId;
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(
					new CliError(
						"Codex did not confirm the request. Inspect the task before retrying a wakeup.",
						"codex_request_timeout",
					),
				);
			}, this.timeoutMs);
			this.pending.set(id, { resolve: (v) => resolve(v as T), reject, timer });
			this.write({ id, method, params });
		});
	}

	async readTask(threadId: string, includeTurns = false): Promise<CodexTask> {
		const result = await this.request<{ thread: CodexTask }>("thread/read", { threadId, includeTurns });
		const task = result?.thread;
		if (
			!task ||
			task.id !== threadId ||
			typeof task.cwd !== "string" ||
			!["idle", "active", "notLoaded", "systemError"].includes(task.status?.type)
		) {
			throw new CliError("This Codex server returned an unsupported task format.", "codex_protocol_unsupported");
		}
		return task;
	}

	async assertNotArchived(threadId: string) {
		let cursor: string | undefined;
		for (let page = 0; page < 100; page++) {
			const result = await this.request<{ data: Array<{ id: string }>; nextCursor?: string | null }>("thread/list", {
				limit: 100,
				archived: false,
				// Empty sourceKinds means interactive tasks, not all tasks.
				sourceKinds: [
					"cli",
					"vscode",
					"exec",
					"appServer",
					"subAgent",
					"subAgentReview",
					"subAgentCompact",
					"subAgentThreadSpawn",
					"subAgentOther",
					"unknown",
				],
				...(cursor ? { cursor } : {}),
			});
			if (!Array.isArray(result.data))
				throw new CliError("Codex cannot verify the selected task.", "codex_protocol_unsupported");
			if (result.data.some((task) => task.id === threadId)) return;
			if (!result.nextCursor) break;
			cursor = result.nextCursor;
		}
		throw new CliError(
			"The selected Codex task is archived, unavailable, or outside the supported listing window. Wakeups are paused.",
			"codex_task_unavailable",
		);
	}

	close() {
		this.fail();
		this.socket.close();
	}

	private write(message: RpcMessage) {
		if (!this.closed) this.socket.send(JSON.stringify(message));
	}
	private removeSocketAlias() {
		if (this.socketAlias) rmSync(this.socketAlias, { recursive: true, force: true });
		this.socketAlias = undefined;
	}
	private fail() {
		this.removeSocketAlias();
		this.closed = true;
		for (const entry of this.pending.values()) {
			clearTimeout(entry.timer);
			entry.reject(unavailable());
		}
		this.pending.clear();
	}
	private receive(frame: string) {
		try {
			const message = JSON.parse(frame) as RpcMessage;
			if (message.method) {
				// Server requests (including approvals) remain pending for the
				// owning client/user. This integration never answers them.
				for (const listener of this.listeners) listener(message);
			} else if (typeof message.id === "number") {
				const entry = this.pending.get(message.id);
				if (entry) {
					clearTimeout(entry.timer);
					this.pending.delete(message.id);
					if (message.error) entry.reject(new CodexRpcError(message.error.code, message.error.message));
					else entry.resolve(message.result);
				}
			}
		} catch {
			this.close();
		}
	}
}

function unavailable() {
	return new CliError(
		"Cannot reach the existing Codex app server. Check its control socket; Yello will not start a replacement server.",
		"codex_unavailable",
	);
}
