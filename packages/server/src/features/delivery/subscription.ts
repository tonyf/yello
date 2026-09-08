import type {
	DeliveryBatch,
	DeliveryCursor,
	DeliveryStreamEvent,
	DeliveryStreamRequest,
} from "@server/protocol/delivery";
import { MAX_DELIVERY_SOURCES } from "@server/protocol/delivery";
import { DeliveryError } from "./errors";

export type SubscriptionDependencies = {
	identityId: string;
	runtimeId: string;
	authorize(): Promise<void>;
	list(): Promise<string[]>;
	describe(chatId: string): Promise<DeliveryCursor>;
	validate(cursor: DeliveryCursor): Promise<void>;
	read(cursor: DeliveryCursor): AsyncGenerator<DeliveryBatch>;
	maintenanceMs?: number;
};

export function validateSources(ids: string[], checkpoints: DeliveryCursor[]) {
	if (ids.length > MAX_DELIVERY_SOURCES)
		throw new DeliveryError(
			"delivery_capacity_exceeded",
			`Delivery supports at most ${MAX_DELIVERY_SOURCES} chats per subscription`,
			422,
		);
	const available = new Set(ids);
	const unauthorized = checkpoints.find((source) => !available.has(source.chatId));
	if (unauthorized)
		throw new DeliveryError(
			"source_unauthorized",
			"A saved chat is unavailable or no longer belongs to this identity",
			403,
			unauthorized.chatId,
		);
}

function wait(ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve, reject) => {
		const finish = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", abort);
			resolve();
		};
		const abort = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", abort);
			reject(signal.reason);
		};
		const timer = setTimeout(finish, ms);
		signal.addEventListener("abort", abort, { once: true });
		if (signal.aborted) abort();
	});
}

type Result = { id: string; result: IteratorResult<DeliveryBatch> } | { error: unknown } | { maintenance: true };

/** Each reader offers once, then waits to be scheduled again. No repeated Promise.race listeners on idle readers. */
class ReadyQueue {
	private readonly events: Result[] = [];
	private wake?: (event: Result) => void;
	offer(event: Result) {
		if (this.wake) {
			const wake = this.wake;
			this.wake = undefined;
			wake(event);
			return;
		}
		if ("maintenance" in event) this.events.unshift(event);
		else this.events.push(event);
	}
	take(): Promise<Result> {
		const event = this.events.shift();
		return event
			? Promise.resolve(event)
			: new Promise((resolve) => {
					this.wake = resolve;
				});
	}
}
/** At most one outstanding batch per chat. A slow downstream never creates an unbounded event queue. */
export async function* subscriptionEvents(
	deps: SubscriptionDependencies,
	request: DeliveryStreamRequest,
	initialIds: string[],
	signal: AbortSignal,
): AsyncGenerator<DeliveryStreamEvent> {
	const cursors = new Map(request.checkpoints.map((source) => [source.chatId, source]));
	const readers = new Map<string, AsyncGenerator<DeliveryBatch>>();
	const ready = new ReadyQueue();
	const schedule = (id: string, reader: AsyncGenerator<DeliveryBatch>) => {
		void reader.next().then(
			(result) => ready.offer({ id, result }),
			(error: unknown) => ready.offer({ error }),
		);
	};
	async function initialSource(id: string): Promise<DeliveryCursor> {
		const saved = cursors.get(id);
		if (saved) {
			await deps.validate(saved);
			return saved;
		}
		const source = await deps.describe(id);
		return request.start === "tail" ? source : { ...source, position: "0" };
	}
	async function* initialize(): AsyncGenerator<DeliveryStreamEvent> {
		// Bound metadata concurrency while emitting baselines before any batches.
		for (let offset = 0; offset < initialIds.length; offset += 4) {
			signal.throwIfAborted();
			const sources = await Promise.all(initialIds.slice(offset, offset + 4).map(initialSource));
			await deps.authorize();
			for (const source of sources) {
				cursors.set(source.chatId, source);
				yield { type: "source", source };
			}
		}
	}
	async function* refresh(): AsyncGenerator<DeliveryStreamEvent> {
		await deps.authorize();
		const ids = await deps.list();
		validateSources(ids, [...cursors.values()]);
		const saved = [...cursors.values()];
		for (let offset = 0; offset < saved.length; offset += 4) {
			await Promise.all(saved.slice(offset, offset + 4).map((cursor) => deps.validate(cursor)));
			await deps.authorize();
			yield { type: "heartbeat" };
		}
		for (const id of ids) {
			if (cursors.has(id)) continue;
			const source = { ...(await deps.describe(id)), position: "0" };
			await deps.authorize();
			cursors.set(id, source);
			yield { type: "source", source };
			const reader = deps.read(source);
			readers.set(id, reader);
			schedule(id, reader);
		}
		await deps.authorize();
		yield { type: "heartbeat" };
	}
	const maintainLater = () => {
		void wait(deps.maintenanceMs ?? 5000, signal).then(
			() => ready.offer({ maintenance: true }),
			(error: unknown) => ready.offer({ error }),
		);
	};
	maintainLater();
	try {
		yield { type: "hello", identityId: deps.identityId, runtimeId: deps.runtimeId };
		yield* initialize();
		yield { type: "initialized" };
		for (const [id, cursor] of cursors) {
			const reader = deps.read(cursor);
			readers.set(id, reader);
			schedule(id, reader);
		}
		while (!signal.aborted) {
			// Maintenance wins a tie so a hot chat cannot starve authorization or discovery.
			const event = await ready.take();
			if ("error" in event) throw event.error;
			if ("maintenance" in event) {
				yield* refresh();
				maintainLater();
				continue;
			}
			if (event.result.done)
				throw new DeliveryError(
					"source_disconnected",
					"Chat stream ended; reconnect from saved checkpoints",
					503,
					event.id,
				);
			await deps.authorize();
			signal.throwIfAborted();
			const batch = event.result.value;
			yield { type: "batch", batch };
			cursors.set(event.id, { ...batch.source, position: batch.end });
			const reader = readers.get(event.id);
			if (reader) schedule(event.id, reader); // Move hot chats behind other ready chats.
		}
		signal.throwIfAborted();
	} finally {
		// The owner aborts upstream operations before returning this generator.
		for (const reader of readers.values()) void reader.return(undefined).catch(() => {});
	}
}
