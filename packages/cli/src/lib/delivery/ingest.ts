import { randomBytes } from "node:crypto";
import type { DeliveryStreamEvent } from "@yellobook/server/delivery-protocol";
import type { StreamClient, StreamOptions, Subscription } from "./client";
import { ID_BYTES, MAX_TIMER_DELAY_MS, TICK_IDLE_MS } from "./constants";
import { DeliveryFailure } from "./errors";
import type { Journal } from "./journal";
import type { Attempt, Fences } from "./types";

export async function reconcileTransport(
	journal: Journal,
	client: StreamClient,
	receiverId: string,
	fences: Fences & { owner: string },
	options: StreamOptions & { deadline: number },
) {
	const { deadline } = options;
	const { owner, assignmentRevision, endpointEpoch, routeRevision, binding, bindingRevision } = fences;
	const attempt: Attempt = {
		owner,
		assignmentRevision,
		endpointEpoch,
		routeRevision,
		binding,
		bindingRevision,
		attemptId: randomBytes(ID_BYTES).toString("hex"),
		requested: [],
		staged: new Map(),
	};
	const receiver = journal.receiver(receiverId, deadline);
	const { hello, sources } = await client.handshake({ start: "tail", checkpoints: [] }, { ...options, deadline });
	// An unrelated identity's complete result cannot refresh this receiver's transport cursors.
	if (hello.identityId !== receiver.identity_id || hello.runtimeId !== receiver.runtime_id)
		throw new DeliveryFailure(
			"Transport handshake identifies another receiver.",
			"stream_contract_violation",
			"stop",
		);
	journal.reconcile(receiverId, attempt, sources, deadline);
}

export type AttemptOutcome =
	| { kind: "complete" | "cancelled"; recorded: number }
	| { kind: "failure"; failure: DeliveryFailure; recorded: number };
export type AttemptOptions = {
	deadline: number;
	journalDeadline?: () => number;
	signal?: AbortSignal;
	idleMs?: number;
	maxMs?: number;
	untilInitialized?: boolean;
};
export async function runAttempt(
	journal: Journal,
	client: StreamClient,
	receiverId: string,
	fences: Fences & { owner: string },
	options: AttemptOptions,
): Promise<AttemptOutcome> {
	const { deadline, signal, idleMs, maxMs = Infinity, untilInitialized = false } = options;
	// Long-lived owners renew statement budgets without imposing a subscription lifetime.
	const stopAt = Math.min(deadline, performance.now() + maxMs);
	const { journalDeadline = () => stopAt } = options;
	const abort = new AbortController();
	const combined = AbortSignal.any([abort.signal, ...[signal].filter((value) => value !== undefined)]);
	let subscription: Subscription | undefined;
	let recorded = 0;
	let failure: DeliveryFailure;
	let boundedCompletion = false;
	const finish = () => {
		boundedCompletion = true;
		abort.abort();
	};
	const timer = setTimeout(finish, Math.min(MAX_TIMER_DELAY_MS, Math.max(0, stopAt - performance.now())));
	let idleTimer: ReturnType<typeof setTimeout> | undefined;
	// Activity only arms a timer after initialization during finite catch-up.
	let initialized = false;
	const activity = (event: DeliveryStreamEvent) => {
		initialized ||= event.type === "initialized";
		if (untilInitialized && initialized) {
			finish();
			return;
		}
		if (!initialized || !Number.isFinite(idleMs)) return;
		clearTimeout(idleTimer);
		idleTimer = setTimeout(finish, idleMs);
	};
	try {
		if (journal.receiver(receiverId, journalDeadline()).baseline_at !== null)
			await reconcileTransport(journal, client, receiverId, fences, {
				deadline: journalDeadline(),
				signal: combined,
			});
		const request = journal.checkpoints(receiverId, journalDeadline());
		const { owner, assignmentRevision, endpointEpoch, routeRevision, binding, bindingRevision } = fences;
		const attempt: Attempt = {
			owner,
			assignmentRevision,
			endpointEpoch,
			routeRevision,
			binding,
			bindingRevision,
			attemptId: randomBytes(ID_BYTES).toString("hex"),
			requested: request.checkpoints,
			staged: new Map(),
		};
		subscription = client.subscribe(request, {
			deadline: stopAt,
			signal: combined,
		});
		for (let next = await subscription.next(); !next.done; ) {
			const event = next.value;
			combined.throwIfAborted();
			try {
				journal.record(receiverId, attempt, event, Date.now(), journalDeadline());
			} catch (error) {
				// Keep exactly this event and suspend reads until a receipt frees capacity.
				switch (true) {
					case error instanceof DeliveryFailure && error.code === "receiver_queue_full":
						break;
					default:
						throw error;
				}
				await new Promise<void>((resolve) => {
					const done = () => {
						clearTimeout(wait);
						combined.removeEventListener("abort", done);
						resolve();
					};
					const wait = setTimeout(done, TICK_IDLE_MS);
					combined.addEventListener("abort", done, { once: true });
				});
				continue;
			}
			recorded++;
			activity(event);
			combined.throwIfAborted();
			next = await subscription.next();
		}
		throw new DeliveryFailure("Delivery stream disconnected.", "delivery_disconnected", "retry");
	} catch (error) {
		switch (true) {
			case error instanceof DeliveryFailure:
				failure = error;
				break;
			default:
				failure = new DeliveryFailure("Delivery attempt failed.", "internal_error", "stop");
		}
	} finally {
		clearTimeout(timer);
		clearTimeout(idleTimer);
		abort.abort();
		subscription?.close();
		await subscription?.return?.();
	}
	switch (true) {
		// Cancellation and finite catch-up completion are normal lifecycle outcomes.
		case signal?.aborted:
			return { kind: "cancelled", recorded };
		case Boolean(boundedCompletion):
			return { kind: "complete", recorded };

		// Only an attributed source failure justifies checking transport ownership.
		case !failure.chatId:
		case ![
			"source_gap",
			"source_missing",
			"source_unauthorized",
			"source_changed",
			"source_rewound",
			"source_record_invalid",
			"source_disconnected",
		].includes(failure.code):
			return { kind: "failure", recorded, failure };
	}
	const receiver = journal.receiver(receiverId, journalDeadline());
	const routes = journal.routes(receiver.server_url, receiver.identity_id, journalDeadline());
	const { chatId } = failure;
	const owner = routes.routes.find((route) => route.chat_id === chatId)?.receiver_id ?? routes.default;
	// Owned checkpoints need explicit recovery and cannot be refreshed from a tail handshake.
	if (owner === receiverId) return { kind: "failure", recorded, failure };

	// The next attempt refreshes transport cursors before building its resume request.
	return {
		kind: "failure",
		recorded,
		failure: new DeliveryFailure("Transport cursors need refresh.", "delivery_reconnect", "retry", 0),
	};
}
