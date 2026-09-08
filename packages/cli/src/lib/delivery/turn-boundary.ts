import type { SessionContext } from "@/lib/session-context";
import { harnessPid } from "@/lib/session-context";
import type { SessionStore } from "@/lib/session-store";
import { CATCH_UP_IDLE_MS, CATCH_UP_MAX_MS, MAX_OFFERS, REOFFER_MS } from "./constants";
import { deliveryContent } from "./envelope";
import { DeliveryFailure, disposition, failureCode, failureMessage } from "./errors";
import type { ReceiverStore } from "./receiver-store";
import { credentials } from "./runtime";
import type { DeliveryClient, Queued } from "./types";

export type BoundaryEvent = "UserPromptSubmit" | "Stop";

/** The receiver a turn-boundary hook may serve for this context, if any. */
export function eligibleReceiver(sessions: SessionStore, context: SessionContext, serverUrl: string) {
	const assignment = sessions.get(context.key, serverUrl);
	if (assignment?.state !== "active" || assignment.preference !== "auto" || !assignment.receiverId) return null;
	if (context.harness === "claude" && !sessions.isNativeSessionCurrent(context.key, harnessPid())) return null;
	const state = sessions.receivers.get(assignment.receiverId);
	return state.enabled ? { assignment, receiverId: assignment.receiverId, receiver: state.receiver } : null;
}

/** Read stream events into the journal until the stream is idle after initialization or the deadline passes. */
async function readUntilIdle(
	store: ReceiverStore,
	id: string,
	owner: string,
	client: DeliveryClient,
	now: () => number,
) {
	const routeRevision = store.get(id).routeRevision;
	const events = client.subscribe(store.subscriptionRequest(id));
	const started = now();
	let initialized = false;
	let idle: ReturnType<typeof setTimeout> | undefined;
	try {
		while (now() - started < CATCH_UP_MAX_MS) {
			const quiet = new Promise<"idle">((resolve) => {
				idle = setTimeout(() => resolve("idle"), initialized ? CATCH_UP_IDLE_MS : CATCH_UP_MAX_MS);
			});
			const next = await Promise.race([events.next(), quiet]);
			clearTimeout(idle);
			if (next === "idle" || next.done) return;
			if (!store.recordStreamEvent(id, owner, next.value, now(), undefined, routeRevision)) return;
			initialized ||= next.value.type === "initialized";
		}
	} finally {
		clearTimeout(idle);
		// return() would queue behind the pending read until the next server frame; aborting settles it now.
		client.close();
		await events.return(undefined).catch(() => {});
	}
}

/**
 * Without a live worker, a hook briefly reads the stream itself so turn-boundary delivery works with no
 * long-running process at all. A worker that owns the endpoint keeps the journal fresh instead.
 */
export async function catchUp(store: ReceiverStore, id: string, now: () => number) {
	let lock: ReturnType<ReceiverStore["acquire"]>;
	try {
		lock = store.acquire(id, "hook");
	} catch (error) {
		if (error instanceof DeliveryFailure && error.code === "receiver_locked") return;
		throw error;
	}
	try {
		const runtime = await credentials(store.get(id).receiver);
		try {
			await readUntilIdle(store, id, lock.owner, runtime.client, now);
		} finally {
			runtime.close();
		}
	} catch (error) {
		const status = { code: failureCode(error), message: failureMessage(error) };
		if (disposition(error) === "stop") store.disable(id, { state: "needs_attention", ...status });
		else store.status(id, { state: "retrying", ...status });
	} finally {
		lock.release();
	}
}

function shouldOffer(head: Queued, event: BoundaryEvent, stopHookActive: boolean, now: number) {
	if (head.phase === "queued") return true;
	if (event === "Stop" && stopHookActive) return false;
	return now - head.offeredAt >= REOFFER_MS && head.offers < MAX_OFFERS;
}

/** Present the queue head to the native session through the hook, and record the offer. */
export function offerAtBoundary(
	store: ReceiverStore,
	id: string,
	event: BoundaryEvent,
	stopHookActive: boolean,
	now: number,
): string | null {
	const head = store.head(id);
	if (!head) return null;
	if (head.phase === "offered" && head.offers >= MAX_OFFERS && now - head.offeredAt >= REOFFER_MS) {
		store.status(id, {
			state: "needs_attention",
			code: "receipt_overdue",
			message: `The native session has not acknowledged batch ${head.id} after ${head.offers} offers. Acknowledge it, or resolve it after pausing the receiver.`,
		});
		return null;
	}
	if (!shouldOffer(head, event, stopHookActive, now)) return null;
	if (!store.offered(id, head.id, { via: "hook", at: now, event })) return null;
	store.status(id, { state: "awaiting_receipt" });
	return deliveryContent(head);
}
