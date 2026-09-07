import { type CodexConnection, CodexRpc, CodexRpcError } from "./codex-rpc";
import { deliveryContent } from "./envelope";
import { DeliveryFailure } from "./errors";
import type { Envelope, NativeAdapter, Pending, Receipt, Recovery } from "./types";

// Structural subset of Codex app-server 0.153.4. Unknown statuses fail closed.
type Turn = {
	id: string;
	status: string;
	items: Array<{ type: string; name?: string; namespace?: string; output?: unknown }>;
};
type Thread = { id: string; status: { type: string }; turns?: Turn[] };
type Page<T> = { data: T[]; nextCursor: string | null };
type Connect = (
	notify: (method: string, params: unknown) => void,
	disconnected: () => void,
) => Promise<CodexConnection>;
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

export class CodexAdapter implements NativeAdapter {
	private connection: CodexConnection | undefined;
	private readonly completed = new Map<string, string>();
	private archived = false;
	private inspectedAt = 0;
	private lastRecovery: Recovery = { status: "unknown" };
	constructor(
		private readonly threadId: string,
		private readonly connect: Connect,
		private readonly now = Date.now,
	) {}

	static forSocket(threadId: string, socketPath: string) {
		return new CodexAdapter(threadId, (notify, disconnected) => CodexRpc.connect(socketPath, notify, disconnected));
	}

	private notify = (method: string, value: unknown) => {
		const params = value as { threadId?: string; turn?: Turn } | undefined;
		if (params?.threadId !== this.threadId) return;
		if (method === "thread/archived") this.archived = true;
		if (method !== "turn/completed" || !params.turn) return;
		this.completed.set(params.turn.id, params.turn.status);
		if (this.completed.size > 1000) this.completed.delete(this.completed.keys().next().value as string);
	};

	private async rpc() {
		if (this.archived) throw new DeliveryFailure("The Codex task is archived.", "codex_archived", "stop");
		if (this.connection) return this.connection;
		const rpc = await this.connect(this.notify, () => {
			this.connection = undefined;
			this.inspectedAt = 0;
		});
		try {
			await this.requireExisting(rpc);
			// Resume attaches this client to the existing task's notifications without changing task settings.
			await rpc.request("thread/resume", { threadId: this.threadId, excludeTurns: true });
			this.connection = rpc;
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
			if (result.data.some((thread) => thread.id === this.threadId)) return;
			if (!result.nextCursor || result.nextCursor === cursor) break;
			cursor = result.nextCursor;
		}
		throw new DeliveryFailure(
			"Could not establish that the existing Codex task is unarchived.",
			"codex_task_unavailable",
			"stop",
		);
	}

	async ready() {
		const rpc = await this.rpc();
		const { thread } = await rpc.request<{ thread: Thread }>("thread/read", {
			threadId: this.threadId,
			includeTurns: false,
		});
		if (thread.id !== this.threadId)
			throw new DeliveryFailure("Codex returned a different task.", "codex_task_mismatch", "stop");
		if (thread.status.type === "idle") return true;
		if (thread.status.type === "active") return false;
		throw new DeliveryFailure("Codex task is not available for delivery.", "codex_task_unavailable", "stop");
	}

	async submit(envelope: Envelope): Promise<Receipt> {
		const rpc = await this.rpc();
		try {
			const { turn } = await rpc.request<{ turn: Turn }>("turn/start", {
				threadId: this.threadId,
				input: [],
				toolOutput: { name: "yello_events", namespace: "yello", output: deliveryContent(envelope) },
			});
			if (!turn?.id) throw new Error("Codex returned no turn receipt");
			this.inspectedAt = 0;
			return { harness: "codex", turnId: turn.id };
		} catch (error) {
			if (error instanceof CodexRpcError) {
				throw new DeliveryFailure(error.message, "codex_rejected", error.rpcCode === -32001 ? "retry" : "stop");
			}
			throw new DeliveryFailure(
				"Codex may have accepted the batch; checking persisted task history.",
				"delivery_outcome_unknown",
				"uncertain",
			);
		}
	}

	async reconcile(pending: Pending): Promise<Recovery> {
		if (pending.phase === "accepted" && pending.receipt.harness === "codex") {
			const status = this.completed.get(pending.receipt.turnId);
			if (status) return this.outcome(pending.receipt.turnId, status);
		}
		if (this.now() - this.inspectedAt < 5000) return this.lastRecovery;
		const rpc = await this.rpc();
		const found = await this.findTurn(rpc, pending);
		this.lastRecovery = found ? this.outcome(found.id, found.status) : { status: "unknown" };
		this.inspectedAt = this.now();
		return this.lastRecovery;
	}

	private outcome(turnId: string, status: string): Recovery {
		if (status === "completed") return { status: "acknowledged" };
		if (status === "inProgress") return { status: "accepted", receipt: { harness: "codex", turnId } };
		throw new DeliveryFailure(
			`Codex delivery turn ${turnId} ended with status ${status}; resolve the batch explicitly.`,
			"codex_turn_incomplete",
			"stop",
		);
	}

	private async findTurn(rpc: CodexConnection, pending: Pending): Promise<Turn | undefined> {
		let cursor: string | null = null;
		for (let page = 0; page < 20; page++) {
			let result: Page<Turn>;
			try {
				result = await rpc.request("thread/turns/list", {
					threadId: this.threadId,
					cursor,
					limit: 25,
					sortDirection: "desc",
					itemsView: "full",
				});
			} catch (error) {
				if (!(error instanceof CodexRpcError) || (error.rpcCode !== -32601 && error.rpcCode !== -32602))
					throw error;
				const { thread } = await rpc.request<{ thread: Thread }>("thread/read", {
					threadId: this.threadId,
					includeTurns: true,
				});
				return thread.turns?.find((turn) => matches(turn, pending));
			}
			const found = result.data.find((turn) => matches(turn, pending));
			if (found) return found;
			if (!result.nextCursor || result.nextCursor === cursor) return undefined;
			cursor = result.nextCursor;
		}
		// Bounded or compacted history cannot prove non-acceptance. Never blindly resubmit.
		return undefined;
	}

	async close() {
		this.connection?.close();
		this.connection = undefined;
	}
}

function matches(turn: Turn, pending: Pending) {
	if (pending.phase === "accepted" && pending.receipt.harness === "codex" && turn.id === pending.receipt.turnId)
		return true;
	return turn.items.some((item) => {
		if (
			item.type !== "functionCallOutput" ||
			item.name !== "yello_events" ||
			item.namespace !== "yello" ||
			typeof item.output !== "string"
		)
			return false;
		try {
			const marker = JSON.parse(item.output);
			return (
				marker.type === "yello.delivery" &&
				marker.batchId === pending.id &&
				marker.receiverId === pending.receiverId &&
				marker.identityId === pending.identityId
			);
		} catch {
			return false;
		}
	});
}
