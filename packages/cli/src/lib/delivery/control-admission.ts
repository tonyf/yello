import type { LifecycleClock } from "./lifecycle-types";
import { PendingQueue } from "./pending-queue";
import { PriorityOrder, type QueueOutcome } from "./work-pool";

export type AdmissionLane = "foreground" | "membership" | "background";

type Completion = ReturnType<typeof Promise.withResolvers<QueueOutcome>>;

type Intent = {
	lane: AdmissionLane;
	queuedAt: number;
	active: boolean;
	run(): Promise<void>;
	failed(error: unknown): void;
	retained: boolean;
	completion?: Completion;
};

const limits = { foreground: 1, membership: 1, background: 2 } as const;

/** One intent per effect. Only callers waiting for a result allocate a completion promise. */
export class ControlAdmission {
	private readonly intents = new Map<string, Intent>();
	private readonly queues = {
		foreground: new PendingQueue<Intent>(),
		membership: new PendingQueue<Intent>(),
		background: new PendingQueue<Intent>(),
		retained: new PendingQueue<Intent>(),
	};
	private readonly active = { foreground: 0, membership: 0, background: 0 };
	private waking = false;
	private closed = false;
	private readonly membershipOrder = new PriorityOrder();
	constructor(private readonly clock: LifecycleClock) {}
	has(key: string) {
		return this.intents.has(key);
	}
	queued(key: string) {
		const intent = this.intents.get(key);

		return intent && !intent.active ? intent.lane : undefined;
	}
	offer(
		key: string,
		lane: AdmissionLane,
		run: () => Promise<void>,
		failed: (error: unknown) => void,
		retained = false,
	) {
		if (this.closed || this.intents.has(key)) return;
		const intent = { lane, run, failed, retained, queuedAt: this.clock.now(), active: false };
		this.intents.set(key, intent);
		this.queue(intent).set(key, intent);
		this.wake();
	}
	join(key: string) {
		const intent = this.intents.get(key);

		if (!intent) return Promise.resolve<QueueOutcome>({ kind: "cancelled-before-start" });
		intent.completion ??= Promise.withResolvers<QueueOutcome>();

		return intent.completion.promise;
	}
	move(key: string, lane: "foreground" | "background") {
		const intent = this.intents.get(key);

		if (!intent || intent.active || intent.lane === "membership") return false;

		if (intent.lane !== lane) {
			this.queue(intent).delete(key);
			intent.lane = lane;
			intent.queuedAt = this.clock.now();
			this.queue(intent).set(key, intent);
		}

		this.wake();

		return true;
	}
	setPriority(key: string, retained: boolean) {
		const intent = this.intents.get(key);

		if (!intent || intent.active || intent.lane !== "membership" || intent.retained === retained) return;
		this.queue(intent).delete(key);
		intent.retained = retained;
		this.queue(intent).set(key, intent);
		this.wake();
	}
	private queue(intent: Intent) {
		return this.queues[intent.lane === "membership" && intent.retained ? "retained" : intent.lane];
	}
	cancel(key: string) {
		const intent = this.intents.get(key);

		if (!intent || intent.active) return;
		this.queue(intent).delete(key);
		this.intents.delete(key);
		intent.completion?.resolve({ kind: "cancelled-before-start" });
	}
	private wake() {
		if (this.waking || this.closed) return;
		this.waking = true;
		queueMicrotask(() => {
			this.waking = false;
			this.drain();
		});
	}
	private next(lane: AdmissionLane) {
		if (lane === "membership")
			return this.membershipOrder.next(this.queues.retained.first(), this.queues.membership.first());

		return this.queues[lane].first();
	}
	private drain() {
		for (const lane of ["foreground", "membership", "background"] as const) {
			while (!this.closed && this.active[lane] < limits[lane]) {
				const next = this.next(lane);

				if (!next) break;
				const [key, intent] = next;
				this.queue(intent).delete(key);
				intent.active = true;
				this.active[lane]++;
				void this.execute(key, intent);
			}
		}
	}
	private async execute(key: string, intent: Intent) {
		try {
			await intent.run();
			intent.completion?.resolve({ kind: "completed" });
		} catch (error) {
			intent.failed(error);
			intent.completion?.reject(error);
		} finally {
			this.active[intent.lane]--;
			this.intents.delete(key);
			this.wake();
		}
	}
	async settled(key: string) {
		if (this.has(key)) await this.join(key);
	}
	snapshot() {
		const lanes = {
			foreground: { active: this.active.foreground, queued: 0, oldestWaitMs: 0 },
			membership: { active: this.active.membership, queued: 0, oldestWaitMs: 0 },
			background: { active: this.active.background, queued: 0, oldestWaitMs: 0 },
		};

		for (const intent of this.intents.values()) {
			if (intent.active) continue;
			const lane = lanes[intent.lane];
			lane.queued++;
			lane.oldestWaitMs = Math.max(lane.oldestWaitMs, this.clock.now() - intent.queuedAt);
		}

		return lanes;
	}
	get activeCount() {
		return this.active.foreground + this.active.membership + this.active.background;
	}
	async close() {
		this.closed = true;

		for (const key of this.intents.keys()) this.cancel(key);
		await Promise.allSettled([...this.intents.keys()].map((key) => this.join(key)));
	}
}
