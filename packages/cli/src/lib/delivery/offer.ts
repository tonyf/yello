import { OUTPUT_RESERVE_MS, SETTLEMENT_BUDGET_MS } from "./constants";
import { deliveryContent, probeContent } from "./envelope";
import type { DeliveryFailure } from "./errors";
import type { Journal } from "./journal";
import type { Fences, Offer, ProbeReservation, ReceiverRow, Settlement } from "./types";

export type NativePresentation = { content: string; receiverId: string; batchId: string; offer: Offer } & (
	| { kind: "message"; chatId: string }
	| { kind: "probe"; connectionGeneration: string }
);
export type PresentationResult =
	| Exclude<Settlement, { kind: "rejected" }>
	| { kind: "rejected"; failure?: DeliveryFailure };
export type NativeCallOptions = { signal?: AbortSignal; deadline?: number };
export interface NativeAdapter {
	readonly via: "codex" | "claude";
	ready(maxAgeMs?: number, options?: NativeCallOptions): Promise<boolean>;
	submit(presentation: NativePresentation, options?: NativeCallOptions): Promise<PresentationResult>;
	close(): Promise<void>;
}
export type Presenter = {
	adapter: NativeAdapter;
	fences: Fences;
	deadline: number;
	now?: number;
	signal?: AbortSignal;
	beforeReserve?: () => void;
} & ({ kind: "message"; receiver: Pick<ReceiverRow, "identity_id"> } | { kind: "probe" });
export type ReserveOptions = {
	receiver: Pick<ReceiverRow, "identity_id">;
	fences: Fences;
	via: Offer["via"];
	event?: Offer["event"];
	continuation?: { active: boolean; chainId: string };
	deadline: number;
	now?: number;
};

/** Hooks stop here and write the returned final carrier through stdout. */
export function reserve(journal: Journal, receiverId: string, options: ReserveOptions) {
	const { receiver, fences, via, event, continuation, deadline, now = Date.now() } = options;
	return journal.reserve(
		{
			receiverId,
			fences,
			via,
			event,
			continuation,
			render: (head) =>
				deliveryContent(
					head,
					{
						id: receiverId,
						identity_id: receiver.identity_id,
						assignment_revision: fences.assignmentRevision,
					},
					event ?? "native",
				),
		},
		now,
		deadline,
	);
}

export async function present(journal: Journal, receiverId: string, presenter: Presenter) {
	const { adapter, fences, signal, deadline, now = Date.now() } = presenter;
	const nativeDeadline = deadline - OUTPUT_RESERVE_MS - SETTLEMENT_BUDGET_MS;
	// Preflight cannot consume the database budget needed to settle a later write.
	if (!(await adapter.ready(undefined, { signal, deadline: nativeDeadline }))) return null;
	// Readiness can yield across a reparenting or cancellation, before a durable reservation exists.
	signal?.throwIfAborted();
	presenter.beforeReserve?.();

	let reserved:
		| { kind: "message"; reservation: NonNullable<ReturnType<typeof reserve>>; presentation: NativePresentation }
		| { kind: "probe"; reservation: ProbeReservation; presentation: NativePresentation };
	if (presenter.kind === "message") {
		const reservation = reserve(journal, receiverId, {
			receiver: presenter.receiver,
			fences,
			via: adapter.via,
			deadline,
			now,
		});
		// An empty or ineligible head must not cause native I/O.
		if (!reservation) return null;

		reserved = {
			kind: "message",
			reservation,
			presentation: {
				kind: "message",
				content: reservation.content,
				receiverId,
				batchId: reservation.batchId,
				chatId: reservation.chat_id,
				offer: reservation.offer,
			},
		};
	} else {
		const generation = fences.connectionGeneration;
		// Only a captured native connection can own a probe.
		if (!generation) return null;

		// A size failure must not consume probe budget.
		const content = probeContent(receiverId, fences.assignmentRevision, generation);
		const reservation = journal.reserveProbe(receiverId, fences, now, deadline);
		// Verified or exhausted connections do not need another probe.
		if (!reservation) return null;

		reserved = {
			kind: "probe",
			reservation,
			presentation: {
				kind: "probe",
				content,
				receiverId,
				batchId: `probe-${generation}`,
				connectionGeneration: generation,
				offer: reservation.offer,
			},
		};
	}
	const result = await adapter.submit(reserved.presentation, { signal, deadline: nativeDeadline });
	// A failed guard suppresses the caller's status writes, including rejection disposition.
	const settled =
		reserved.kind === "message"
			? journal.settle(reserved.reservation, result, deadline)
			: journal.settleProbe(reserved.reservation, result, deadline);
	return { reservation: reserved.reservation, settled, result: settled ? result : undefined };
}
