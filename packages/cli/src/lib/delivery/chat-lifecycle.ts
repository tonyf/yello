import { CliError } from "@/lib/json-output";
import type { DeliveryCoordinator } from "./coordinator";
import type { ChildFailure, OperationKind } from "./lifecycle-types";

type Retained = { coordinator?: DeliveryCoordinator };

export type ReviewReason = "unclaimed" | "retained" | "fenced" | "mutation-uncertain";

function reviewState(failure: ChildFailure, coordinator?: DeliveryCoordinator): ChatPhase {
	const reason: ReviewReason =
		["delivery_outcome_unknown", "fence_installation_requires_inspection"].includes(failure.code) ||
		coordinator?.uncertain
			? "mutation-uncertain"
			: failure.code === "ownership_conflict" || failure.code === "writer_fenced"
				? "fenced"
				: coordinator
					? "retained"
					: "unclaimed";

	return { kind: "review", reason, coordinator, failure };
}

export type ChatPhase =
	| { kind: "dormant" }
	| { kind: "initializing" }
	| { kind: "live"; coordinator: DeliveryCoordinator }
	| ({ kind: "review"; reason: ReviewReason; failure: ChildFailure } & Retained)
	| ({ kind: "recovering"; step: "draining" | "drained" | "validating" | "claiming"; previous: ChatPhase } & Retained)
	| { kind: "retiring" };

export class ChatLifecycle {
	readonly instance = crypto.randomUUID();
	readonly lifetime = new AbortController();
	private current: ChatPhase = { kind: "dormant" };
	private scope = 0;
	private readonly failures = new Map<OperationKind, ChildFailure>();
	get phase() {
		return this.current;
	}
	get coordinator(): DeliveryCoordinator | undefined {
		return "coordinator" in this.current ? this.current.coordinator : undefined;
	}
	get recovering() {
		return this.current.kind === "recovering";
	}
	get initializing() {
		return this.current.kind === "initializing";
	}
	get failure() {
		return this.current.kind === "review"
			? this.current.failure
			: ([...this.failures.values()].find((failure) => failure.retryAt === undefined) ??
					[...this.failures.values()].at(-1));
	}
	assertAdmission() {
		if (this.recovering) throw new CliError("Chat recovery is in progress.", "recovery_in_progress");
		this.lifetime.signal.throwIfAborted();
	}
	assertWriterAdmission() {
		this.assertAdmission();

		if (
			this.coordinator?.paused ||
			(this.current.kind === "review" && ["fenced", "mutation-uncertain"].includes(this.current.reason))
		)
			throw new CliError("Inspect this chat before another writer operation.", "writer_requires_inspection");
	}
	beginInitialization() {
		this.assertAdmission();
		this.current = { kind: "initializing" };
	}
	coordinatorScope() {
		const scope = this.scope;

		return () => {
			this.lifetime.signal.throwIfAborted();

			if (scope !== this.scope) throw new CliError("Chat writer changed.", "writer_requires_inspection");
		};
	}
	install(coordinator: DeliveryCoordinator, initializeFailure?: ChildFailure) {
		this.lifetime.signal.throwIfAborted();
		const recovery = this.current.kind === "recovering" && this.current.step === "claiming";

		if (this.current.kind === "recovering" && this.current.step === "draining") {
			this.current = { ...this.current, coordinator, previous: { kind: "live", coordinator } };
		} else this.current = { kind: "live", coordinator };

		if (recovery) this.failures.clear();
		else this.succeeded("initialize", initializeFailure);
	}
	finishInitialization() {
		if (this.current.kind === "initializing") this.current = { kind: "dormant" };

		if (this.current.kind === "recovering" && this.current.previous.kind === "initializing")
			this.current = { ...this.current, previous: { kind: "dormant" } };
	}
	failed(operation: OperationKind, failure: ChildFailure) {
		if (this.current.kind === "retiring") return;
		this.failures.set(operation, failure);

		if (failure.retryAt === undefined) {
			const review = reviewState(failure, this.coordinator);

			if (this.current.kind === "recovering") this.current = { ...this.current, previous: review };
			else this.current = review;
		}
	}
	failureFor(operation: OperationKind) {
		return this.failures.get(operation);
	}
	succeeded(operation: OperationKind, previous: ChildFailure | undefined) {
		if (this.failures.get(operation) !== previous) return false;
		this.failures.delete(operation);

		return true;
	}
	retryReady(operation: OperationKind, now: number) {
		if (
			(this.current.kind === "review" && operation !== "check") ||
			this.current.kind === "retiring" ||
			this.recovering
		)
			return false;
		const failure = this.failures.get(operation);

		return !failure || (failure.retryAt !== undefined && failure.retryAt <= now);
	}
	assertRecoveryAdmission() {
		if (this.current.kind === "recovering" && this.current.step === "drained") return;
		this.assertAdmission();
	}
	beginRecovery() {
		this.assertRecoveryAdmission();
		const previous = this.current.kind === "recovering" ? this.current.previous : this.current;
		this.current = { kind: "recovering", step: "draining", previous, coordinator: this.coordinator };
	}
	completePendingDrain() {
		if (this.current.kind === "recovering" && this.current.step === "draining")
			this.current = { ...this.current, step: "drained" };
	}
	validateRecovery() {
		if (this.current.kind !== "recovering") throw new Error("recovery_obsolete");
		this.current = { ...this.current, step: "validating" };
	}
	claimRecovery() {
		if (this.current.kind !== "recovering" || this.current.step !== "validating")
			throw new Error("recovery_obsolete");
		this.scope++;
		this.current = { kind: "recovering", step: "claiming", previous: { kind: "dormant" }, coordinator: undefined };
	}
	failRecovery(failure: ChildFailure, drainPending = false) {
		if (this.current.kind !== "recovering" || drainPending) return;
		this.current = this.current.step === "claiming" ? reviewState(failure) : this.current.previous;
	}
	stop() {
		this.coordinator?.setReceiving(false);
		this.current = { kind: "retiring" };
		this.lifetime.abort();
	}
}
