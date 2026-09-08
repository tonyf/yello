import { type CodexConnection, CodexRpc, CodexRpcError, type Notify } from "./codex-rpc";
import { CODEX_ACTIVE_TURN_MIN_VERSION, CODEX_PREFLIGHT_TIMEOUT_MS } from "./constants";
import { deliveryContent } from "./envelope";
import { DeliveryFailure } from "./errors";
import type { NativeAdapter, NativeEvent, Offer } from "./types";

// Structural subset of app-server 0.153. Unknown statuses fail closed.
type Turn = { id: string; status: string };
type Thread = {
	id: string;
	status: { type: string };
	parentThreadId?: string | null;
	canAcceptDirectInput?: boolean | null;
	source?: unknown;
};
type Page<T> = { data: T[]; nextCursor: string | null };
type Connect = (notify: Notify, disconnected: () => void) => Promise<CodexConnection>;

const sourceKinds = [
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
];

export function assertCodexDestination(thread: Pick<Thread, "parentThreadId" | "canAcceptDirectInput" | "source">) {
	const subagent = typeof thread.source === "object" && thread.source !== null && "subAgent" in thread.source;
	if (thread.canAcceptDirectInput === false || thread.parentThreadId || subagent)
		throw new DeliveryFailure(
			"This Codex subagent cannot receive direct native input. Select its identity with --receive manual.",
			"delivery_unsupported",
			"stop",
		);
}

/** Older servers reject `turn/start` with `toolOutput` while a turn is active; they are served when idle. */
export function supportsActiveTurnDelivery(serverVersion: string | undefined) {
	if (!serverVersion) return false;
	const parse = (value: string) => value.split(".").map(Number);
	const [actual, minimum] = [parse(serverVersion), parse(CODEX_ACTIVE_TURN_MIN_VERSION)];
	for (let index = 0; index < 3; index++) {
		if ((actual[index] ?? 0) !== (minimum[index] ?? 0)) return (actual[index] ?? 0) > (minimum[index] ?? 0);
	}
	return true;
}

/** Pushes events into an existing Codex task as tool output on a new turn. */
export class CodexAdapter implements NativeAdapter {
	connectionGeneration?: string;
	private connection: CodexConnection | undefined;
	private readonly turns = new Map<string, string>();
	private archived = false;
	private readiness?: { at: number; ready: boolean };
	constructor(
		private readonly threadId: string,
		private readonly connect: Connect,
		private readonly now = Date.now,
	) {}

	static forSocket(threadId: string, socketPath: string) {
		return new CodexAdapter(threadId, (notify, disconnected) => CodexRpc.connect(socketPath, notify, disconnected));
	}

	/** Cheap selection-time check that the task exists and can accept input; never starts anything. */
	static async preflight(threadId: string, socketPath: string) {
		const rpc = await CodexRpc.connect(
			socketPath,
			() => {},
			() => {},
			CODEX_PREFLIGHT_TIMEOUT_MS,
		);
		try {
			const { thread } = await rpc.request<{ thread: Thread }>("thread/read", { threadId, includeTurns: false });
			if (thread.id !== threadId)
				throw new DeliveryFailure("Codex returned a different task.", "codex_task_mismatch", "stop");
			assertCodexDestination(thread);
		} finally {
			rpc.close();
		}
	}

	private notify: Notify = (method, value) => {
		const params = value as { threadId?: string; turn?: Turn } | undefined;
		if (params?.threadId !== this.threadId) return;
		this.readiness = undefined;
		if (method === "thread/archived") this.archived = true;
		if (method === "turn/completed" && params.turn) {
			this.turns.set(params.turn.id, params.turn.status);
			if (this.turns.size > 1000) this.turns.delete(this.turns.keys().next().value as string);
		}
	};

	private async rpc() {
		if (this.archived) throw new DeliveryFailure("The Codex task is archived.", "codex_archived", "stop");
		if (this.connection) return this.connection;
		const rpc = await this.connect(this.notify, () => {
			this.connection = undefined;
			this.connectionGeneration = undefined;
			this.readiness = undefined;
		});
		try {
			await this.requireExisting(rpc);
			// Resume attaches this client to the task's notifications without changing task settings.
			await rpc.request("thread/resume", { threadId: this.threadId, excludeTurns: true });
			this.connection = rpc;
			this.connectionGeneration = crypto.randomUUID();
			return rpc;
		} catch (error) {
			rpc.close();
			throw error;
		}
	}

	private async requireExisting(rpc: CodexConnection) {
		let cursor: string | null = null;
		for (let page = 0; page < 100; page++) {
			const result: Page<Thread> = await rpc.request("thread/list", {
				archived: false,
				sourceKinds,
				limit: 100,
				cursor,
			});
			const found = result.data.find((thread) => thread.id === this.threadId);
			if (found) return assertCodexDestination(found);
			if (!result.nextCursor || result.nextCursor === cursor) break;
			cursor = result.nextCursor;
		}
		throw new DeliveryFailure(
			"Could not establish that the Codex task exists and is unarchived.",
			"codex_task_unavailable",
			"stop",
		);
	}

	async ready(maxAgeMs = 0) {
		const rpc = await this.rpc();
		if (this.readiness && this.now() - this.readiness.at < maxAgeMs) return this.readiness.ready;
		const { thread } = await rpc.request<{ thread: Thread }>("thread/read", {
			threadId: this.threadId,
			includeTurns: false,
		});
		if (thread.id !== this.threadId)
			throw new DeliveryFailure("Codex returned a different task.", "codex_task_mismatch", "stop");
		assertCodexDestination(thread);
		if (thread.status.type !== "idle" && thread.status.type !== "active")
			throw new DeliveryFailure("Codex task is not available for delivery.", "codex_task_unavailable", "stop");
		const ready = thread.status.type === "idle" || supportsActiveTurnDelivery(rpc.serverVersion);
		this.readiness = { at: this.now(), ready };
		return ready;
	}

	/**
	 * A JSON-RPC error means the turn did not start, so the event stays queued. A transport failure after
	 * the request was sent may or may not have started a turn; the offer is recorded as uncertain and the
	 * engine re-offers after the normal window, which the delivery contract allows.
	 */
	async submit(event: NativeEvent): Promise<Offer> {
		const rpc = await this.rpc();
		let sent = false;
		let turn: Turn | undefined;
		try {
			const request = rpc.request<{ turn?: Turn }>("turn/start", {
				threadId: this.threadId,
				input: [],
				toolOutput: { name: "yello_events", namespace: "yello", output: deliveryContent(event) },
			});
			sent = true;
			turn = (await request).turn;
		} catch (error) {
			if (error instanceof CodexRpcError)
				throw new DeliveryFailure(error.message, "codex_rejected", error.disposition);
			if (!sent || !(error instanceof DeliveryFailure)) throw error;
			return { via: "codex", at: this.now(), uncertain: true };
		}
		if (!turn?.id) throw new DeliveryFailure("Codex returned no turn receipt.", "codex_rejected", "stop");
		return { via: "codex", at: this.now(), turnId: turn.id };
	}

	failed(offer: Offer) {
		const status = offer.turnId ? this.turns.get(offer.turnId) : undefined;
		return status === "failed" || status === "interrupted";
	}

	async close() {
		this.connection?.close();
		this.connection = undefined;
		this.connectionGeneration = undefined;
		this.readiness = undefined;
	}
}
