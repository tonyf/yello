import { type CodexConnection, CodexRpc, CodexRpcError } from "./codex-rpc";
import { CODEX_ACTIVE_DELIVERY_MIN_VERSION, MAX_RETAINED_RECEIPTS } from "./constants";
import { deliveryContent } from "./envelope";
import { DeliveryFailure } from "./errors";
import type { NativeAdapter, NativeEvent, Pending, Receipt, Recovery } from "./types";

// Structural subset of Codex app-server 0.153.4. Unknown statuses fail closed.
type Turn = {
	id: string;
	status: string;
	items: Array<{ type: string; name?: string; namespace?: string; output?: unknown }>;
};
type Thread = {
	id: string;
	status: { type: string };
	turns?: Turn[];
	parentThreadId?: string | null;
	canAcceptDirectInput?: boolean | null;
	source?: unknown;
};

export function assertCodexDestination(thread: Pick<Thread, "parentThreadId" | "canAcceptDirectInput" | "source">) {
	if (
		thread.canAcceptDirectInput === false ||
		thread.parentThreadId ||
		(typeof thread.source === "object" && thread.source !== null && "subAgent" in thread.source)
	)
		throw new DeliveryFailure(
			"This Codex subagent cannot receive direct native input. Select its identity with --receive manual; use a separate Codex task for automatic wake-ups.",
			"delivery_unsupported",
			"stop",
		);
}
type Page<T> = { data: T[]; nextCursor: string | null };
type Connect = (
	notify: (method: string, params: unknown) => void,
	disconnected: () => void,
	signal: AbortSignal,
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
	connectionGeneration?: string;
	private connection: CodexConnection | undefined;
	private readonly completed = new Map<string, string>();
	private archived = false;
	private abort = new AbortController();
	private readiness?: { at: number; ready: boolean };
	constructor(
		private readonly threadId: string,
		private readonly connect: Connect,
		private readonly now = Date.now,
	) {}

	static async preflight(threadId: string, socketPath: string) {
		const rpc = await CodexRpc.connect(
			socketPath,
			() => {},
			() => {},
			3000,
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

	static forSocket(threadId: string, socketPath: string) {
		return new CodexAdapter(threadId, (notify, disconnected, signal) =>
			CodexRpc.connect(socketPath, notify, disconnected, undefined, signal),
		);
	}

	private notify = (method: string, value: unknown) => {
		const params = value as { threadId?: string; turn?: Turn } | undefined;
		if (params?.threadId !== this.threadId) return;
		if (
			["thread/status/changed", "thread/archived", "thread/closed", "turn/started", "turn/completed"].includes(
				method,
			)
		)
			this.readiness = undefined;
		if (method === "thread/archived") this.archived = true;
		if (method !== "turn/completed" || !params.turn) return;
		this.completed.set(params.turn.id, params.turn.status);
		if (this.completed.size > MAX_RETAINED_RECEIPTS)
			this.completed.delete(this.completed.keys().next().value as string);
	};

	private async rpc() {
		const signal = this.abort.signal;
		signal.throwIfAborted();
		if (this.archived) throw new DeliveryFailure("The Codex task is archived.", "codex_archived", "stop");
		if (this.connection) return this.connection;
		const rpc = await this.connect(
			this.notify,
			() => {
				this.connection = undefined;
				this.connectionGeneration = undefined;
				this.readiness = undefined;
			},
			signal,
		);
		try {
			signal.throwIfAborted();
			this.connection = rpc; // close() must also cancel attach/resume requests.
			await this.requireExisting(rpc);
			// Resume attaches this client to the existing task's notifications without changing task settings.
			await rpc.request("thread/resume", { threadId: this.threadId, excludeTurns: true });
			this.connection = rpc;
			this.connectionGeneration = crypto.randomUUID();
			return rpc;
		} catch (error) {
			this.connection = undefined;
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
			if (found) {
				assertCodexDestination(found);
				return;
			}
			if (!result.nextCursor || result.nextCursor === cursor) break;
			cursor = result.nextCursor;
		}
		throw new DeliveryFailure(
			"Could not establish that the existing Codex task is unarchived.",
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
		if (thread.status.type === "idle" || thread.status.type === "active") {
			const ready = thread.status.type === "idle" || supportsActiveDelivery(rpc.serverVersion);
			this.readiness = { at: this.now(), ready };
			return ready;
		}
		throw new DeliveryFailure("Codex task is not available for delivery.", "codex_task_unavailable", "stop");
	}

	async submit(envelope: NativeEvent): Promise<Receipt> {
		const rpc = await this.rpc();
		try {
			const { turn } = await rpc.request<{ turn: Turn }>("turn/start", {
				threadId: this.threadId,
				input: [],
				toolOutput: { name: "yello_events", namespace: "yello", output: deliveryContent(envelope) },
			});
			if (!turn?.id) throw new Error("Codex returned no turn receipt");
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
			return { status: "accepted", receipt: pending.receipt };
		}
		const rpc = await this.rpc();
		const found = await this.findTurn(rpc, pending);
		return found ? this.outcome(found.id, found.status) : { status: "unknown" };
	}

	private outcome(turnId: string, status: string): Recovery {
		if (status === "inProgress" || status === "completed")
			return { status: "accepted", receipt: { harness: "codex", turnId } };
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
				// Full-history reads remain documented; use one bounded response if pagination is unsupported.
				// https://learn.chatgpt.com/docs/app-server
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
		this.abort.abort();
		this.abort = new AbortController();
		this.connection?.close();
		this.connection = undefined;
		this.connectionGeneration = undefined;
		this.readiness = undefined;
	}
}

function matches(turn: Turn, pending: Pending) {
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
				marker.type === (pending.kind === "probe" ? "yello.probe" : "yello.delivery") &&
				marker.assignmentRevision === pending.assignmentRevision &&
				marker.batchId === pending.id &&
				marker.receiverId === pending.receiverId &&
				marker.identityId === pending.identityId
			);
		} catch {
			return false;
		}
	});
}

function supportsActiveDelivery(version?: string) {
	if (!version || !/^\d+\.\d+\.\d+$/.test(version)) return false;
	const actual = version.split(".").map(Number);
	const minimum = CODEX_ACTIVE_DELIVERY_MIN_VERSION.split(".").map(Number);
	for (let index = 0; index < minimum.length; index++) {
		if (actual[index] !== minimum[index]) return actual[index] > minimum[index];
	}
	return true;
}
