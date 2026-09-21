import type { ApprovalInfo } from "@auth/agent";
import { CliError } from "@/lib/json-output";
import { jsonData, type ToolData } from "./result";

export type Operation = {
	id: string;
	state: "running" | "approval_required" | "complete" | "failed";
	approval?: ApprovalInfo;
	result?: ToolData;
	error?: ReturnType<typeof toolError>;
};

type Entry = { signature: string; operation: Operation; controller: AbortController; completedAt?: number };

/** Slow owner approvals and model downloads outlive a single host tool timeout. */
export class ToolOperations {
	private readonly entries = new Map<string, Entry>();
	constructor(private readonly now: () => number = Date.now) {}
	private prune() {
		for (const [key, entry] of this.entries)
			if (entry.completedAt !== undefined && this.now() - entry.completedAt >= 15 * 60_000) this.entries.delete(key);
	}
	list(scope: string) {
		this.prune();

		return [...this.entries].flatMap(([key, entry]) => (key.startsWith(`${scope}/`) ? [{ ...entry.operation }] : []));
	}
	async start(
		scope: string,
		kind: string,
		signature: string,
		run: (approval: (info: ApprovalInfo) => void, signal: AbortSignal) => Promise<ToolData>,
	) {
		this.prune();
		const key = `${scope}/${kind}`;
		const previous = this.entries.get(key);

		if (previous && ["running", "approval_required"].includes(previous.operation.state)) {
			if (previous.signature !== signature)
				throw new CliError(
					"An operation of this kind is already pending. Inspect get_context before changing it.",
					"operation_pending",
				);

			return { ...previous.operation };
		}

		if (!previous && this.entries.size >= 128)
			throw new CliError(
				"Too many recent operations. Finish pending operations before retrying.",
				"operation_limit",
			);

		const operation: Operation = { id: crypto.randomUUID(), state: "running" };
		const controller = new AbortController();

		const entry: Entry = {
			signature,
			operation,
			controller,
		};

		this.entries.set(key, entry);
		let notify = () => {};

		const progress = new Promise<void>((resolve) => {
			notify = resolve;
		});

		const done = run((approval) => {
			operation.state = "approval_required";
			operation.approval = approval;
			notify();
		}, controller.signal).then(
			(result) => {
				operation.result = result;
				operation.state = "complete";
				entry.completedAt = this.now();
			},
			(error) => {
				operation.state = "failed";
				operation.error = toolError(error);
				entry.completedAt = this.now();
			},
		);

		// Bound the initial call without sleeping or keeping a tool open during approval/download.
		let timer: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([
			done,
			progress,
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, 1000);
			}),
		]);
		clearTimeout(timer);

		return { ...operation };
	}
	close() {
		for (const { controller } of this.entries.values()) controller.abort();
		this.entries.clear();
	}
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Exception boundary for API, filesystem, SDK, and transport failures.
export function toolError(error: unknown) {
	if (error instanceof CliError)
		return {
			code: error.code,
			message: error.message,
			status: error.status,
			details: errorDetails(error.details),
			requestId: error.requestId,
			retryAfterSeconds: error.retryAfterSeconds,
		};

	if (error instanceof Error && error.name === "AbortError")
		return { code: "cancelled", message: "The operation was cancelled. Inspect state before retrying a write." };

	return {
		code: "internal_error",
		message: "Yello could not complete this operation. Check local runtime diagnostics.",
	};
}

function errorDetails<T>(details: T) {
	try {
		return jsonData(details);
	} catch {
		return undefined;
	} // Non-JSON exception internals do not belong in a tool response.
}
