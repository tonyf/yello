import { CliError } from "@/lib/json-output";
import { DeliveryFailure } from "./errors";
import type { NativeAdapter, NativeCallOptions, NativePresentation, PresentationResult } from "./offer";

/** A deferred batch waits for the next Codex turn boundary; the hook clears this backoff when it arrives. */
export const AWAITING_HOOK_RETRY_SECONDS = 3600;

export const CODEX_HOOKS_WARNING = {
	code: "codex_hooks_fallback",
	message:
		"Yello is using Codex hooks as a fallback. Incoming messages cannot wake this task while it is idle; they are collected when a turn ends or you send a prompt.",
};

export type DrainOptions = { signal?: AbortSignal; quietMs?: number; maxMs?: number };

/**
 * Codex hosts without a reachable native endpoint receive input through the plugin's Stop and
 * UserPromptSubmit hooks. Presentations are collected only while one of those hooks is draining.
 */
export class CodexHookAdapter implements NativeAdapter {
	readonly via = "codex";
	private collecting?: { contents: string[]; touched: () => void };
	private closed = false;
	private readonly listeners = new Set<() => void>();
	onReadinessChange(changed: () => void) {
		this.listeners.add(changed);

		return () => {
			this.listeners.delete(changed);
		};
	}
	get draining() {
		return this.collecting !== undefined;
	}
	async ready() {
		return !this.closed;
	}
	async submit(presentation: NativePresentation, options: NativeCallOptions = {}): Promise<PresentationResult> {
		if (this.closed) return { kind: "rejected", failure: new CodexHookClosed() };

		if (!this.collecting) return { kind: "rejected", failure: awaitingHook() };
		await options.beforeWrite?.();
		options.signal?.throwIfAborted();

		// The collector can end between the authority check and this write.
		if (!this.collecting) return { kind: "rejected", failure: awaitingHook() };
		this.collecting.contents.push(presentation.content);

		this.collecting.touched();

		return { kind: "success" };
	}
	/** Collect every presentation the manager can produce until the window goes quiet. */
	async drain({ signal, quietMs = 1000, maxMs = 5000 }: DrainOptions = {}): Promise<string[]> {
		if (this.closed) throw new CodexHookClosed();

		if (this.collecting) throw new CliError("A Codex hook is already collecting input.", "hook_drain_in_progress");
		const contents: string[] = [];

		let quietTimer: ReturnType<typeof setTimeout> | undefined,
			finish = () => {};

		const touched = () => {
			clearTimeout(quietTimer);
			quietTimer = setTimeout(() => finish(), quietMs);
		};

		this.collecting = { contents, touched };

		for (const changed of this.listeners) changed();

		try {
			await new Promise<void>((resolve) => {
				finish = () => resolve();
				signal?.addEventListener("abort", finish, { once: true });
				setTimeout(finish, maxMs).unref();
				touched();
			});
		} finally {
			clearTimeout(quietTimer);
			signal?.removeEventListener("abort", finish);
			this.collecting = undefined;
		}

		return contents;
	}
	async close() {
		this.closed = true;
		this.collecting = undefined;
	}
}

function awaitingHook() {
	return new DeliveryFailure(
		"No Codex hook is collecting input.",
		"awaiting_hook",
		"retry",
		AWAITING_HOOK_RETRY_SECONDS,
	);
}

class CodexHookClosed extends DeliveryFailure {
	constructor() {
		super("The Codex hook connector is closed.", "codex_unavailable", "stop");
	}
}
