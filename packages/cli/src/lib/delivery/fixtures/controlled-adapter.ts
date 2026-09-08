import { classifyTurnStart } from "../codex";
import { CodexRpcError, CodexTransportError } from "../codex-rpc";
import { DeliveryFailure } from "../errors";
import type { Journal } from "../journal";
import type { NativeAdapter, NativeCallOptions, NativePresentation, PresentationResult } from "../offer";
import { deadline as journalDeadline } from "./journal";

export type AdapterBehavior = "success" | "uncertain" | "block" | { code: number; message: string };
export class ControlledAdapter implements NativeAdapter {
	readonly via = "codex";
	readonly submitted: NativePresentation[] = [];
	behavior: AdapterBehavior = "success";
	available = true;
	private releasePending?: (result: PresentationResult) => void;
	private entered = Promise.withResolvers<NativePresentation>();
	constructor(private readonly journal: Journal) {}
	async ready(_maxAgeMs?: number, options: NativeCallOptions = {}) {
		if (options.deadline !== undefined && performance.now() >= options.deadline)
			throw new DeliveryFailure("Controlled readiness timed out.", "request_timeout", "retry");
		return this.available;
	}
	async submit(presentation: NativePresentation, options: NativeCallOptions = {}): Promise<PresentationResult> {
		const { receiverId, offer } = presentation;
		if (options.deadline !== undefined && performance.now() >= options.deadline)
			return {
				kind: "rejected",
				failure: new DeliveryFailure("Controlled submission timed out.", "request_timeout", "retry"),
			};
		const deadline = journalDeadline();
		const saved =
			presentation.kind === "message"
				? this.journal.head(receiverId, deadline)?.offer
				: this.journal.connection(receiverId, deadline)?.probe;
		if (saved?.offerId !== offer.offerId) throw new Error("submit must observe the durable offered row");
		this.submitted.push(presentation);
		this.entered.resolve(presentation);
		if (this.behavior === "block")
			return new Promise<PresentationResult>((resolve) => {
				const cancel = () => finish({ kind: "uncertain" });
				const finish = (result: PresentationResult) => {
					options.signal?.removeEventListener("abort", cancel);
					this.releasePending = undefined;
					clearTimeout(timer);
					resolve(result);
				};
				const timer =
					options.deadline === undefined
						? undefined
						: setTimeout(cancel, Math.max(0, options.deadline - performance.now()));
				this.releasePending = finish;
				options.signal?.addEventListener("abort", cancel, { once: true });
				if (options.signal?.aborted) cancel();
			});
		if (this.behavior === "success") return classifyTurnStart({ kind: "success", turnId: "controlled-turn" });
		const error =
			this.behavior === "uncertain"
				? new CodexTransportError("Lost reply", "codex_unavailable", true)
				: new CodexRpcError(this.behavior.code, this.behavior.message);
		return classifyTurnStart({ kind: "error", error });
	}
	waitForSubmit() {
		return this.entered.promise;
	}
	release(result: PresentationResult = { kind: "success", turnId: "released" }) {
		this.releasePending?.(result);
		this.entered = Promise.withResolvers<NativePresentation>();
	}
	async close() {
		this.release({ kind: "uncertain" });
	}
}
