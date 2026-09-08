import { readAssignment, writeAssignment } from "./delivery/assignments";
import { DeliveryDatabase, databasePath } from "./delivery/database";
import { ReceiverStore } from "./delivery/receiver-store";
import { type Endpoint, endpointKey, type Receiver } from "./delivery/types";
import { CliError } from "./json-output";
import { type SessionContext, supportsAutomaticDelivery } from "./session-context";
import type { ReceivePreference, SessionAssignment } from "./session-types";

export type Selection = {
	context: SessionContext;
	serverUrl: string;
	identityId: string;
	runtimeId: string;
	handle: string;
	preference?: ReceivePreference;
	endpoint?: Endpoint;
	replay?: boolean;
};

const switchPending = (message: string) => new CliError(message, "identity_switch_pending");

/** Assignments of native contexts to identities, and the native session lifecycle facts hooks report. */
export class SessionStore {
	readonly receivers: ReceiverStore;
	constructor(readonly database: DeliveryDatabase) {
		this.receivers = new ReceiverStore(database);
	}
	private get db() {
		return this.database.handle;
	}
	close() {
		this.database.close();
	}

	get(contextKey: string, serverUrl: string) {
		return readAssignment(this.db, contextKey, serverUrl);
	}
	private save(assignment: SessionAssignment) {
		writeAssignment(this.db, assignment);
	}

	/**
	 * Publish the assignment and, for a receiver that has not discovered its chats yet, claim the worker
	 * lock in the same transaction so setup can run initial discovery before any worker attaches.
	 */
	select(selection: Selection) {
		return this.database.transaction(() => {
			const assignment = this.selectLocked(selection);
			const id = assignment.receiverId;
			const initialization =
				assignment.state === "active" &&
				assignment.preference === "auto" &&
				id &&
				!this.receivers.get(id).initialDone &&
				!this.receivers.worker(id)?.running
					? this.receivers.acquire(id, "setup")
					: undefined;
			return { assignment, initialization };
		});
	}
	private selectLocked(selection: Selection): SessionAssignment {
		const previous = this.get(selection.context.key, selection.serverUrl);
		const same = previous?.identityId === selection.identityId && previous.runtimeId === selection.runtimeId;
		const preference = selection.preference ?? previous?.preference ?? "auto";
		this.assertSelectable(selection, preference);
		if (previous && !same) {
			const switching = this.stopPrevious(previous);
			if (switching) return switching;
		}
		const now = Date.now();
		const assignment: SessionAssignment = {
			context: selection.context,
			serverUrl: selection.serverUrl,
			identityId: selection.identityId,
			runtimeId: selection.runtimeId,
			handle: selection.handle,
			revision: same && previous ? previous.revision : crypto.randomUUID(),
			preference,
			state: "active",
			receiverId: same ? (previous?.receiverId ?? null) : null,
			createdAt: previous?.createdAt ?? now,
			updatedAt: now,
		};
		if (selection.endpoint && preference !== "manual")
			assignment.receiverId = this.attach(assignment, selection.endpoint, selection.replay ?? false);
		this.applyPreference(assignment);
		this.save(assignment);
		return assignment;
	}
	private assertSelectable(selection: Selection, preference: ReceivePreference) {
		if (selection.endpoint && !endpointMatches(selection.context, selection.endpoint))
			throw new CliError(
				"The native endpoint must belong to the exact calling context. Use --receive manual when unsupported.",
				"receiver_session_mismatch",
			);
		if (preference === "auto" && (!selection.endpoint || this.isNativeChild(selection.context.key)))
			throw new CliError(
				"This context has no native delivery target. Use --receive manual.",
				"delivery_unsupported",
			);
	}
	private applyPreference(assignment: SessionAssignment) {
		const id = assignment.receiverId;
		if (!id) return;
		if (assignment.preference !== "auto") this.receivers.disable(id, { state: assignment.preference });
		else if (!this.receivers.get(id).enabled) this.receivers.enable(id);
	}
	/** An offered batch fences the switch; a live worker is asked to stop and the switch completes on retry. */
	private stopPrevious(previous: SessionAssignment): SessionAssignment | null {
		const id = previous.receiverId;
		if (!id) return null;
		this.receivers.assertNoReply(id);
		if (this.receivers.head(id)?.phase === "offered")
			throw switchPending(
				"Acknowledge or resolve the offered batch before switching identities. The current identity remains selected.",
			);
		if (this.receivers.worker(id)?.running) {
			const switching = { ...previous, state: "switching" as const, updatedAt: Date.now() };
			this.save(switching);
			this.receivers.disable(id, { state: "switching" });
			this.receivers.stopWorker(id);
			return switching;
		}
		this.receivers.disable(id, { state: "inactive" });
		return null;
	}
	/** One journal per identity per context survives renames, runtime rotation, and endpoint changes. */
	private attach(assignment: SessionAssignment, endpoint: Endpoint, replay: boolean) {
		const key = [assignment.context.key, assignment.serverUrl, assignment.identityId] as const;
		const existing = this.db
			.query<{ receiver_id: string }, [string, string, string]>(
				"SELECT receiver_id FROM assignment_receiver WHERE context_key=? AND server_url=? AND identity_id=?",
			)
			.get(...key);
		if (!existing) {
			const receiver: Receiver = {
				id: crypto.randomUUID(),
				serverUrl: assignment.serverUrl,
				runtimeId: assignment.runtimeId,
				identityId: assignment.identityId,
				handle: assignment.handle,
				endpoint,
				replay,
				createdAt: Date.now(),
				assignment: { contextKey: assignment.context.key, revision: assignment.revision },
			};
			this.receivers.create(receiver, assignment.preference === "auto");
			this.db.query("INSERT INTO assignment_receiver VALUES (?,?,?,?)").run(...key, receiver.id);
			return receiver.id;
		}
		const { receiver } = this.receivers.get(existing.receiver_id);
		const rotated = receiver.runtimeId !== assignment.runtimeId;
		const moved = endpointKey(receiver.endpoint) !== endpointKey(endpoint);
		if ((rotated || moved) && this.receivers.worker(receiver.id)?.running)
			throw switchPending(
				"The previous receiver is still running. Stop it before changing its credentials or endpoint.",
			);
		if (rotated) {
			this.receivers.assertNoReply(receiver.id);
			if (this.receivers.head(receiver.id)?.phase === "offered")
				throw switchPending("Acknowledge or resolve the offered batch before rotating credentials.");
		}
		this.receivers.update({
			...receiver,
			runtimeId: assignment.runtimeId,
			endpoint,
			handle: assignment.handle,
			assignment: { contextKey: assignment.context.key, revision: assignment.revision },
		});
		// Only unoffered metadata changes; IDs, message references, and positions stay intact.
		this.db
			.query(
				"UPDATE inbox SET envelope=json_set(envelope,'$.assignmentRevision',?) WHERE receiver_id=? AND phase='queued'",
			)
			.run(assignment.revision, receiver.id);
		return receiver.id;
	}

	setPreference(contextKey: string, serverUrl: string, preference: ReceivePreference) {
		return this.database.transaction(() => {
			const current = this.get(contextKey, serverUrl);
			if (!current)
				throw new CliError("This context has no assigned identity. Run agent use.", "session_unassigned");
			if (current.state === "switching") throw switchPending("Complete the identity switch with agent use first.");
			if (preference === "auto" && !current.receiverId)
				throw new CliError(
					"Run agent use --receive auto to set up the native receiver.",
					"delivery_setup_required",
				);
			const updated = { ...current, preference, updatedAt: Date.now() };
			this.save(updated);
			if (updated.receiverId) {
				if (preference === "auto") this.receivers.enable(updated.receiverId);
				else this.receivers.disable(updated.receiverId, { state: preference });
			}
			return updated;
		});
	}

	// Native lifecycle facts reported by hooks.

	/** Claude reuses one process across /clear; only the most recently started main session is current. */
	registerNativeSession(harnessPid: number, contextKey: string) {
		this.db.query("INSERT OR REPLACE INTO native_session VALUES (?,?)").run(harnessPid, contextKey);
	}
	nativeSession(harnessPid: number) {
		return (
			this.db
				.query<{ context_key: string }, [number]>("SELECT context_key FROM native_session WHERE harness_pid=?")
				.get(harnessPid)?.context_key ?? null
		);
	}
	isNativeSessionCurrent(contextKey: string, harnessPid: number) {
		const current = this.nativeSession(harnessPid);
		return current === null || current === contextKey;
	}
	registerNativeChild(contextKey: string, parentContextKey: string) {
		this.db.query("INSERT OR REPLACE INTO native_child VALUES (?,?)").run(contextKey, parentContextKey);
	}
	isNativeChild(contextKey: string) {
		return !!this.db.query("SELECT 1 FROM native_child WHERE context_key=?").get(contextKey);
	}
}

export function endpointMatches(context: SessionContext, endpoint: Endpoint) {
	return (
		supportsAutomaticDelivery(context) &&
		context.harness !== "standalone" &&
		endpoint.harness === context.harness &&
		(endpoint.harness === "codex" ? endpoint.threadId : endpoint.sessionId) === context.sessionId
	);
}

export function openSessions(path = databasePath()) {
	return new SessionStore(DeliveryDatabase.open(path));
}

/** Read one assignment without creating or migrating anything. Commands call this at most once each. */
export function readSessionAssignment(contextKey: string, serverUrl: string): SessionAssignment | null {
	const database = DeliveryDatabase.openReadOnly();
	if (!database) return null;
	try {
		return readAssignment(database.handle, contextKey, serverUrl);
	} finally {
		database.close();
	}
}
