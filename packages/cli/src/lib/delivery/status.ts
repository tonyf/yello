import type { SessionAssignment } from "@/lib/session-types";
import { STREAM_FRESH_MS } from "./constants";
import type { ReceiverState } from "./receiver-store";
import type { ConnectionState, Queued } from "./types";

export type DeliveryEvidence = {
	assignment: SessionAssignment;
	credentials: boolean;
	hooksInstalled: boolean;
	state: ReceiverState | null;
	worker: { pid: number; running: boolean } | null;
	connection: ConnectionState | null;
	head: Queued | null;
	now: number;
};

/**
 * `ready`: a live push path is verified and the stream is fresh.
 * `turn_boundary`: hooks deliver at prompts and turn ends; no push path is connected.
 * `awaiting_receipt`: an event was offered and the native session has not acknowledged it.
 */
export type DeliveryState =
	| "ready"
	| "turn_boundary"
	| "awaiting_receipt"
	| "connecting"
	| "verifying"
	| "offline"
	| "needs_setup"
	| "needs_attention";

export function deliveryState(evidence: DeliveryEvidence): DeliveryState {
	const { assignment, credentials, hooksInstalled, state, worker, connection, head, now } = evidence;
	if (assignment.preference !== "auto") return "offline";
	if (!credentials || !state) return credentials ? "needs_setup" : "needs_attention";
	if (state.status.state === "needs_attention") return "needs_attention";
	if (head?.phase === "offered") return "awaiting_receipt";
	if (!worker?.running) return hooksInstalled ? "turn_boundary" : "needs_setup";
	if (!connection?.active || state.status.state === "retrying") return "connecting";
	const fresh = state.initialDone && state.scanAt > now - STREAM_FRESH_MS;
	return assignment.state === "active" && state.enabled && fresh && connection.verifiedAt ? "ready" : "verifying";
}
