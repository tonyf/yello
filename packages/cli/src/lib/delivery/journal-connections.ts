import { randomBytes } from "node:crypto";
import { ID_BYTES, MAX_OFFERS, REOFFER_MS } from "./constants";
import type { JournalTransaction } from "./database";
import { DeliveryFailure } from "./errors";
import { settlementCurrent } from "./journal-queue";
import { assertFences, connection } from "./journal-state";
import { processOutcome } from "./process-identity";
import type { EndpointLockRow, Fences, Offer, ProbeReservation, ReceiverRow, Selector, Settlement } from "./types";

export function connect(tx: JournalTransaction, id: string, fences: Fences, path: "codex" | "claude", now: number) {
	const { receiver: r } = assertFences(tx, id, fences);
	if (!fences.owner) throw new DeliveryFailure("Connection requires an endpoint owner.", "owner_stale", "stop");
	const generation = randomBytes(ID_BYTES).toString("hex");
	tx.run(
		"INSERT INTO connection VALUES (?,?,?,?,?,?,?,1,?,0,NULL,NULL) ON CONFLICT(receiver_id) DO UPDATE SET generation=excluded.generation,owner=excluded.owner,endpoint_epoch=excluded.endpoint_epoch,assignment_revision=excluded.assignment_revision,binding_revision=excluded.binding_revision,path=excluded.path,active=1,connected_at=excluded.connected_at,probe_offers=0,probe=NULL,verified_at=NULL",
		id,
		generation,
		fences.owner,
		fences.endpointEpoch,
		fences.assignmentRevision,
		fences.bindingRevision ?? null,
		path,
		now,
	);
	// Adapter reconnection can only retire a push failure from this endpoint lifetime.
	tx.run(
		`UPDATE receiver SET failure=NULL WHERE id=?
		 AND json_extract(failure,'$.subsystem')='push'
		 AND json_extract(failure,'$.endpointEpoch')=?
		 AND json_extract(failure,'$.code')<>'receipt_overdue'`,
		id,
		r.endpoint_epoch,
	);
	return connection(tx, id);
}
export function deactivate(tx: JournalTransaction, id: string, generation: string, owner: string) {
	return (
		tx.run(
			"UPDATE connection SET active=0,verified_at=NULL,probe=NULL WHERE receiver_id=? AND generation=? AND owner=?",
			id,
			generation,
			owner,
		) > 0
	);
}
export function reserveProbe(tx: JournalTransaction, id: string, fences: Fences, now: number): ProbeReservation | null {
	const { receiver: r, connection: c } = assertFences(tx, id, fences);
	if (!r.enabled || !c?.active || c.verified_at !== null || c.probe_offers >= MAX_OFFERS) return null;
	if (!fences.owner || fences.connectionGeneration !== c.generation || c.owner !== fences.owner)
		throw new DeliveryFailure("Probe connection changed.", "owner_stale", "stop");
	if (c.probe && now - c.probe.at < REOFFER_MS) return null;
	const offer: Offer = {
		offerId: randomBytes(ID_BYTES).toString("hex"),
		via: c.path,
		at: now,
		assignmentRevision: fences.assignmentRevision,
		endpointEpoch: fences.endpointEpoch,
		routeRevision: fences.routeRevision,
		owner: fences.owner,
		connectionGeneration: c.generation,
	};
	if (fences.bindingRevision !== undefined) offer.bindingRevision = fences.bindingRevision;
	tx.run("UPDATE connection SET probe_offers=probe_offers+1,probe=? WHERE receiver_id=?", JSON.stringify(offer), id);
	return { receiverId: id, offer, fences: { ...fences }, previous: { probe: c.probe, probe_offers: c.probe_offers } };
}
export function settleProbe(tx: JournalTransaction, reservation: ProbeReservation, result: Settlement) {
	const { receiverId, fences, offer, previous } = reservation;
	const current = settlementCurrent(tx, receiverId, fences);
	if (!current) return false;
	const c = current.connection;
	// Acknowledgement can win the race with native settlement and is never undone.
	if (!c || c.verified_at !== null || c.probe?.offerId !== offer.offerId) return false;
	if (result.kind === "rejected") {
		tx.run(
			"UPDATE connection SET probe=?,probe_offers=? WHERE receiver_id=?",
			null,
			previous.probe_offers,
			receiverId,
		);
		return true;
	}
	const settled = { ...c.probe };
	if (result.kind === "uncertain") settled.uncertain = true;
	if (result.kind === "success" && result.turnId !== undefined) settled.turnId = result.turnId;
	tx.run("UPDATE connection SET probe=? WHERE receiver_id=?", JSON.stringify(settled), receiverId);
	return true;
}
export function ackProbe(tx: JournalTransaction, selector: Selector, r: ReceiverRow, now: number) {
	const { receiverId, batchId, connectionGeneration } = selector;
	if (!connectionGeneration || batchId !== `probe-${connectionGeneration}`)
		throw new DeliveryFailure("Probe id does not match its connection.", "batch_mismatch", "stop");
	const c = connection(tx, receiverId);
	if (
		!c?.active ||
		c.generation !== connectionGeneration ||
		c.assignment_revision !== r.assignment_revision ||
		c.endpoint_epoch !== r.endpoint_epoch
	)
		throw new DeliveryFailure("Probe connection changed.", "batch_unknown", "stop");
	const lock = tx.get<EndpointLockRow>(
		"SELECT * FROM endpoint_lock WHERE endpoint_key=? AND receiver_id=? AND owner=?",
		r.endpoint_key,
		receiverId,
		c.owner,
	);
	if (!lock || processOutcome(lock.pid, lock.process_start) === "dead")
		throw new DeliveryFailure("Probe owner changed.", "owner_stale", "stop");

	if (c.verified_at !== null) return { batchId, advanced: false };
	if (!c.probe) throw new DeliveryFailure("Probe has not been offered.", "batch_not_offered", "stop");
	tx.run("UPDATE connection SET verified_at=?,probe=NULL WHERE receiver_id=?", now, receiverId);
	return { batchId, advanced: true };
}
