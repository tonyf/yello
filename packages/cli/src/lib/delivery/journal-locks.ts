import { randomBytes } from "node:crypto";
import { ID_BYTES } from "./constants";
import type { JournalTransaction } from "./database";
import { DeliveryFailure } from "./errors";
import {
	assertBinding,
	assertFences,
	assertNoReply,
	assignment,
	receiver,
	selectedHead,
	validateSelector,
} from "./journal-state";
import { processIdentity, processOutcome } from "./process-identity";
import type { EndpointLockRow, Fences, LockRole, Selector } from "./types";

export function acquireEndpoint(
	tx: JournalTransaction,
	id: string,
	revision: string,
	...request:
		| [role: Exclude<LockRole, "channel">, now: number]
		| [role: "channel", now: number, binding: Required<Pick<Fences, "binding" | "bindingRevision">>]
) {
	const [role, now, binding] = request;
	const r = receiver(tx, id);
	const a = assignment(tx, r.context_key);
	if (a?.state !== "active" || a.receiver_id !== id || a.revision !== revision)
		throw new DeliveryFailure("Assignment changed.", "assignment_changed", "stop");
	// Channel ownership must capture a live binding before the lock becomes visible.
	if (role === "channel") {
		if (r.endpoint.harness !== "claude")
			throw new DeliveryFailure("Claude binding changed.", "binding_changed", "stop");
		assertBinding(tx, r, binding ?? {}, role);
	}

	const old = tx.get<EndpointLockRow>("SELECT * FROM endpoint_lock WHERE endpoint_key=?", r.endpoint_key);
	if (old && processOutcome(old.pid, old.process_start) !== "dead")
		throw new DeliveryFailure("Endpoint is locked.", "receiver_locked", "stop");
	const start = processIdentity(process.pid);
	if (!start) throw new DeliveryFailure("Current process identity is unavailable.", "harness_pid_unavailable", "stop");
	const owner = randomBytes(ID_BYTES).toString("hex");
	tx.run(
		"INSERT INTO endpoint_lock VALUES (?,?,?,?,?,?,?) ON CONFLICT(endpoint_key) DO UPDATE SET receiver_id=excluded.receiver_id,role=excluded.role,owner=excluded.owner,pid=excluded.pid,process_start=excluded.process_start,acquired_at=excluded.acquired_at",
		r.endpoint_key,
		id,
		role,
		owner,
		process.pid,
		start,
		now,
	);
	return { owner, receiver: r, assignment: a };
}
export function acquireReply(tx: JournalTransaction, selector: Selector, now: number, fences?: Fences) {
	const { receiverId, batchId } = selector;
	const r = validateSelector(tx, selector);
	if (fences) assertFences(tx, receiverId, fences);
	const head = selectedHead(tx, selector);
	assertNoReply(tx, receiverId, batchId);
	const start = processIdentity(process.pid);
	if (!start) throw new DeliveryFailure("Current process identity is unavailable.", "harness_pid_unavailable", "stop");
	const owner = randomBytes(ID_BYTES).toString("hex");
	tx.run("INSERT INTO reply_lock VALUES (?,?,?,?,?,?)", receiverId, batchId, owner, process.pid, start, now);
	return {
		owner,
		head,
		fences: {
			...fences,
			assignmentRevision: r.assignment_revision,
			endpointEpoch: r.endpoint_epoch,
			routeRevision: r.route_revision,
		},
	};
}
