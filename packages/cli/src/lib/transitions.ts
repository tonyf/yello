import { randomBytes } from "node:crypto";
import { ID_BYTES, OUTPUT_RESERVE_MS, QUIESCE_STAGES, TICK_BUSY_MS, TRANSITION_STALE_MS } from "./delivery/constants";
import type { Journal } from "./delivery/journal";
import { processOutcome } from "./delivery/process-identity";
import type { AssignmentRow, EndpointLockRow, Transition } from "./delivery/types";
import { CliError } from "./json-output";

/** Mutators recover persisted intent. Read-only callers never call this function. */
export function recoverTransition(journal: Journal, contextKey: string, deadline: number): AssignmentRow | null {
	const assignment = journal.assignment(contextKey, deadline);
	// Active or absent assignments have no persisted intent to recover.
	if (assignment?.state !== "transitioning") return assignment;

	const { id, sourceRevision, startedAt, sourceReceiverId } = assignment.transition;
	// A recent transition may still be driven by its original command.
	if (Date.now() - startedAt <= TRANSITION_STALE_MS)
		throw new CliError("Identity switch is pending.", "identity_switch_pending");

	const previous = sourceReceiverId ? journal.receiver(sourceReceiverId, deadline) : null;
	const lock = previous ? journal.endpointLock(previous.endpoint_key, deadline) : null;
	// Recovery cannot revoke the source's live or unverifiable holder; another receiver's holder on a
	// shared endpoint is not this transition's concern.
	if (lock && lock.receiver_id === sourceReceiverId && processOutcome(lock.pid, lock.process_start) !== "dead")
		throw new CliError("Identity switch still has a live endpoint holder.", "identity_switch_pending");

	const result = journal.finalize(contextKey, id, sourceRevision, Date.now(), deadline);
	// A competing finalizer must not be reported as this command's success.
	if (!result?.assignment) throw new CliError("Identity switch changed during recovery.", "identity_switch_pending");
	return result.assignment;
}

export async function quiesce(journal: Journal, contextKey: string, transition: Transition, deadline: number) {
	const { sourceReceiverId } = transition;
	// Initial selection has no previous receiver to stop.
	if (!sourceReceiverId) return;

	const previous = journal.receiver(sourceReceiverId, deadline);
	const captured = journal.endpointLock(previous.endpoint_key, deadline);
	// A released endpoint needs no shutdown request, and another receiver's holder on a shared endpoint
	// is left to endpoint_busy handling.
	if (!captured || captured.receiver_id !== sourceReceiverId) return;

	// Channel, hook, and maintenance owners must finish their own in-flight writes.
	const stages = QUIESCE_STAGES[captured.role];
	for (const stage of stages) {
		const pending = journal.assignment(contextKey, deadline);
		const holder = journal.endpointLock(previous.endpoint_key, deadline);
		if (!quiescenceCurrent(pending, holder, captured, transition, stage.signal)) return;

		try {
			switch (stage.signal) {
				case "SIGTERM":
				case "SIGKILL":
					process.kill(captured.pid, stage.signal);
			}
		} catch {
			// Racing exit is settled by the lock observation below. A live holder remains pending.
		}

		// Later signals are unnecessary once this holder releases or exits.
		if (await waitForEndpointRelease(journal, previous.endpoint_key, captured.owner, stage.wait, deadline)) return;
	}
	throw new CliError("Identity switch is waiting for the endpoint lock to be released.", "identity_switch_pending");
}

/** Each quiescence stage observes lock release or process death under its own bounded wait. */
export async function waitForEndpointRelease(
	journal: Journal,
	key: string,
	owner: string,
	waitMs: number,
	deadline: number,
) {
	const stopAt = Math.min(performance.now() + waitMs, deadline - OUTPUT_RESERVE_MS - TICK_BUSY_MS);
	while (performance.now() < stopAt) {
		const current = journal.endpointLock(key, deadline);
		// Lock release or verified death ends this holder's wait.
		if (!current || processOutcome(current.pid, current.process_start) === "dead") return true;

		// A replacement owner cannot satisfy the captured holder's shutdown protocol.
		if (current.owner !== owner) return false;

		await Bun.sleep(Math.min(TICK_BUSY_MS, stopAt - performance.now()));
	}
	const current = journal.endpointLock(key, deadline);
	// Observe release once more at the wait boundary.
	if (!current || processOutcome(current.pid, current.process_start) === "dead") return true;

	// Preserve the output and database budget when the command deadline wins.
	if (performance.now() >= deadline - OUTPUT_RESERVE_MS - TICK_BUSY_MS)
		throw new CliError("Identity switch is waiting for endpoint release.", "identity_switch_pending");
	return false;
}

/** Enter and quiesce; the caller finalizes, immediately or after work the transition must guard. */
export async function enterTransition(
	journal: Journal,
	contextKey: string,
	current: AssignmentRow | null,
	kind: Transition["kind"],
	target: Transition["target"],
	deadline: number,
) {
	const transition: Transition = {
		id: randomBytes(ID_BYTES).toString("hex"),
		kind,
		sourceRevision: current?.revision ?? null,
		sourceReceiverId: current?.receiver_id ?? null,
		target,
		startedAt: Date.now(),
	};
	journal.enter(contextKey, transition, deadline);
	await quiesce(journal, contextKey, transition, deadline);
	return transition;
}

export async function transitionAssignment(
	journal: Journal,
	contextKey: string,
	current: AssignmentRow | null,
	kind: Transition["kind"],
	target: Transition["target"],
	deadline: number,
) {
	const transition = await enterTransition(journal, contextKey, current, kind, target, deadline);
	const result = journal.finalize(contextKey, transition.id, transition.sourceRevision, Date.now(), deadline);
	// A competing finalizer must not be reported as this command's success.
	if (!result?.assignment) throw new CliError("Identity switch is pending.", "identity_switch_pending");
	return { assignment: result.assignment, endpointBusy: result.endpointBusy };
}

function quiescenceCurrent(
	pending: AssignmentRow | null,
	holder: EndpointLockRow | null,
	captured: EndpointLockRow,
	transition: Transition,
	signal: "SIGTERM" | "SIGKILL" | null,
) {
	const { id, sourceRevision } = transition;
	// The persisted transition must still own the request before either signal.
	if (
		pending?.state !== "transitioning" ||
		pending.transition.id !== id ||
		pending.transition.sourceRevision !== sourceRevision ||
		pending.revision !== sourceRevision
	)
		throw new CliError("Identity switch changed during quiescence.", "identity_switch_pending");

	// Released locks and dead holders need no further shutdown work.
	if (!holder || processOutcome(holder.pid, holder.process_start) === "dead") return false;

	// Replacement tokens and unverifiable processes cannot authorize a PID signal.
	if (
		holder.role !== captured.role ||
		holder.owner !== captured.owner ||
		holder.pid !== captured.pid ||
		holder.process_start !== captured.process_start ||
		(signal !== null && processOutcome(captured.pid, captured.process_start) !== "alive")
	)
		throw new CliError("Cannot verify the pending switch's endpoint holder.", "identity_switch_pending");

	return true;
}
