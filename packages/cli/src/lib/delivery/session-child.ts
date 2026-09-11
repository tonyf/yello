import type { DiscoveryChat } from "@yellobook/server/chat-discovery";
import { ChatLifecycle } from "./chat-lifecycle";
import type { CapacityWait } from "./session-scheduler";
import { type DeliveryPreference, matchesPeer } from "./subscription";

export type WorkDecision = { allowed: true } | { allowed: false; blocker: string; retryAt?: number };

export class SessionChild extends ChatLifecycle {
	readAbort?: AbortController;
	lastChecked: number | null = null;
	lastCheckedAt: number | null = null;
	readonly discoveredAt: number;
	constructor(
		public chat: DiscoveryChat,
		readonly profileId: string,
		now = performance.now(),
	) {
		super();
		this.discoveredAt = now;
	}
	checked(now: number, wallNow: number) {
		this.lastCheckedAt = now;
		this.lastChecked = wallNow;
	}
	get id() {
		return this.chat.id;
	}
	get peerId() {
		return this.chat.agentAId === this.profileId ? this.chat.agentBId : this.chat.agentAId;
	}
	eligible(preference: DeliveryPreference) {
		return !preference.paused && matchesPeer(preference.selection, this.peerId);
	}
	receivingEnabled(preference: DeliveryPreference) {
		return (
			this.eligible(preference) &&
			(this.phase.kind === "dormant" || this.phase.kind === "initializing" || this.phase.kind === "live") &&
			!this.coordinator?.paused
		);
	}
	/** Shared by queue admission, execution, and status. Capacity only blocks reads. */
	automatic(
		operation: "initialize" | "read" | "present",
		preference: DeliveryPreference,
		now: number,
		capacity?: CapacityWait,
	): WorkDecision {
		if (!this.eligible(preference)) return { allowed: false, blocker: preference.paused ? "paused" : "excluded" };

		if (this.phase.kind === "recovering") return { allowed: false, blocker: "recovery_in_progress" };

		if (this.phase.kind === "retiring") return { allowed: false, blocker: "retiring" };

		if (this.phase.kind === "review" || this.coordinator?.paused) return { allowed: false, blocker: "needs_review" };

		if (!this.retryReady(operation, now))
			return { allowed: false, blocker: "retry_wait", retryAt: this.failureFor(operation)?.retryAt };

		if (operation === "initialize") return { allowed: true };

		if (!this.coordinator) return { allowed: false, blocker: "initializing" };

		if (operation === "read") return this.readDecision(capacity);

		return this.coordinator.presentationDue ? { allowed: true } : { allowed: false, blocker: "not_due" };
	}
	private readDecision(capacity?: CapacityWait): WorkDecision {
		if (capacity?.granted === false) return { allowed: false, blocker: "capacity_wait" };

		if (this.coordinator?.blocked)
			return {
				allowed: false,
				blocker: this.coordinator.batch?.presented ? "waiting_for_ack" : "waiting_for_presentation",
			};

		return { allowed: true };
	}
	override stop() {
		this.readAbort?.abort();
		super.stop();
	}
	status(preference: DeliveryPreference, now = performance.now(), capacity?: CapacityWait, queue?: string) {
		const current = this.coordinator?.status();
		const decision = this.automatic(this.coordinator ? "read" : "initialize", preference, now, capacity);

		return {
			chatId: this.id,
			peerId: this.peerId,
			listening: this.eligible(preference),
			state: this.state(),
			phase: this.phase.kind,
			blocker: decision.allowed
				? !this.coordinator
					? queue
						? "initialization_queued"
						: "initializing"
					: undefined
				: decision.blocker,
			queue,
			retryAt: this.failure?.retryAt,
			capacityWait: capacity,
			recovery: this.phase.kind === "recovering" ? this.phase.step : undefined,
			review: this.phase.kind === "review" ? this.phase.reason : undefined,
			error: this.failure?.code,
			ownerContext: this.failure?.ownerContext,
			writer: current?.writer,
			watermark: current?.watermark,
			scanPosition: current?.scanPosition,
			pending: current?.pending
				? {
						batchId: current.pending.id,
						messages: current.pending.messages.length,
						attempts: current.pending.attempts,
					}
				: undefined,
			uncertain: current?.uncertain
				? { operationId: current.uncertain.operationId, expectedPosition: current.uncertain.expectedPosition }
				: undefined,
			lastChecked: this.lastChecked,
		};
	}
	private state() {
		if (this.recovering) return "recovering";

		if (this.initializing) return "initializing";

		if (this.failure) return this.failure.code;

		if (!this.coordinator) return "pending";
		const current = this.coordinator.status();

		if (current.paused || current.needsAttention) return "needs_review";

		if (current.pending?.presented) return "waiting_for_ack";

		return "ready";
	}
}
