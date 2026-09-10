import type { DiscoveryChat } from "@yellobook/server/chat-discovery";
import type { DeliveryCoordinator } from "./coordinator";
import { type DeliveryPreference, matchesPeer } from "./subscription";

export type ChildFailure = { code: string; retryAt?: number; ownerContext?: string };

export class SessionChild {
	coordinator?: DeliveryCoordinator;
	failure?: ChildFailure;
	readAbort?: AbortController;
	lastChecked: number | null = null;
	readonly discoveredAt = Date.now();
	initializing = false;
	readonly lifetime = new AbortController();
	constructor(
		public chat: DiscoveryChat,
		readonly profileId: string,
	) {}
	get id() {
		return this.chat.id;
	}
	get peerId() {
		return this.chat.agentAId === this.profileId ? this.chat.agentBId : this.chat.agentAId;
	}
	eligible(preference: DeliveryPreference) {
		return !preference.paused && matchesPeer(preference.selection, this.peerId);
	}
	stop() {
		this.lifetime.abort();
		this.readAbort?.abort();
		this.coordinator?.setReceiving(false);
	}
	status(preference: DeliveryPreference) {
		const current = this.coordinator?.status();

		return {
			chatId: this.id,
			peerId: this.peerId,
			listening: this.eligible(preference),
			state: this.state(),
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
		if (this.initializing) return "initializing";

		if (this.failure) return this.failure.code;

		if (!this.coordinator) return "pending";
		const current = this.coordinator.status();

		if (current.paused || current.needsAttention) return "needs_review";

		if (current.pending?.presented) return "waiting_for_ack";

		return "ready";
	}
}
