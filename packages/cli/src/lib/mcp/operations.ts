import { AgentAuthSDKError, type ApprovalInfo } from "@auth/agent";
import { CliError, errorDocument } from "@/lib/json-output";
import { jsonData, type ToolData } from "./result";

export type Operation = {
	id: string;
	kind: string;
	origin: string;
	state: "running" | "approval_required" | "complete" | "failed" | "outcome_unknown";
	approval?: ApprovalInfo;
	result?: ToolData;
	error?: ReturnType<typeof toolError>;
};

type Entry = {
	reader: string;
	signature: string;
	operation: Operation;
	controller: AbortController;
	completedAt?: number;
};

/** Slow owner approvals and model downloads outlive a single host tool timeout. */
export class ToolOperations {
	private readonly entries = new Map<string, Entry>();
	constructor(private readonly now: () => number = Date.now) {}
	private prune() {
		for (const [key, entry] of this.entries)
			if (entry.completedAt !== undefined && this.now() - entry.completedAt >= 15 * 60_000) this.entries.delete(key);
	}
	list(reader: string) {
		this.prune();

		return [...this.entries.values()].flatMap((entry) => (entry.reader === reader ? [{ ...entry.operation }] : []));
	}
	async start(
		scope: string,
		kind: string,
		signature: string,
		run: (approval: (info: ApprovalInfo) => void, signal: AbortSignal) => Promise<ToolData>,
		reader = scope,
	) {
		this.prune();

		const previous = [...this.entries.values()].find(
			(entry) =>
				entry.reader === reader &&
				entry.operation.origin === scope &&
				entry.operation.kind === kind &&
				["running", "approval_required"].includes(entry.operation.state),
		);

		if (previous) {
			if (previous.signature !== signature)
				throw new CliError(
					"An operation of this kind is already pending. Inspect get_context before changing it.",
					"operation_pending",
				);

			return { ...previous.operation };
		}

		if (this.entries.size >= 128)
			throw new CliError(
				"Too many recent operations. Finish pending operations before retrying.",
				"operation_limit",
			);

		const operation: Operation = { id: crypto.randomUUID(), kind, origin: scope, state: "running" };
		const controller = new AbortController();

		const entry: Entry = {
			reader,
			signature,
			operation,
			controller,
		};

		this.entries.set(operation.id, entry);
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
				operation.state =
					error instanceof CliError &&
					["visibility_outcome_unknown", "mutation_outcome_unknown"].includes(error.code)
						? "outcome_unknown"
						: "failed";
				operation.error = toolError(error);

				// Uncertain mutations remain inspectable for this process's lifetime, within the registry cap.
				if (operation.state !== "outcome_unknown") entry.completedAt = this.now();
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
	if (error instanceof CliError || error instanceof AgentAuthSDKError) {
		const projected = errorDocument(error).error;

		return { ...projected, details: errorDetails(projected.details) };
	}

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
