import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CliError } from "@/lib/json-output";
import { RECEIVER_SCHEMA_VERSION } from "./delivery/constants";
import { ReceiverStore } from "./delivery/store";
import { type Endpoint, endpointKey, type Receiver } from "./delivery/types";
import { type SessionContext, supportsAutomaticDelivery } from "./session-context";
import type { ReceivePreference, SessionAssignment } from "./session-types";

type Selection = {
	context: SessionContext;
	serverUrl: string;
	identityId: string;
	runtimeId: string;
	handle: string;
	preference?: ReceivePreference;
	endpoint?: Endpoint;
	replay?: boolean;
};

export function sessionDatabasePath() {
	return join(process.env.YELLO_CONFIG_DIR ?? join(homedir(), ".config", "yello"), "delivery", "receivers.sqlite");
}

/** Read assignments without schema writes; each get observes commits made during awaited auth work. */
export function openSessionAssignmentReader(path = sessionDatabasePath()) {
	let db: Database | undefined;
	return {
		get(contextKey: string, serverUrl: string): SessionAssignment | null {
			if (!db) {
				if (!existsSync(path)) return null;
				db = new Database(path, { readonly: true, strict: true });
				db.exec("PRAGMA busy_timeout=5000");
				if (
					db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version !==
					RECEIVER_SCHEMA_VERSION
				)
					throw new CliError(
						"This delivery database uses an unsupported schema. Use a fresh YELLO_CONFIG_DIR and authorize your identities again.",
						"delivery_version_unsupported",
					);
			}
			return readAssignment(db, contextKey, serverUrl);
		},
		close() {
			db?.close();
		},
	};
}

export function readSessionAssignment(contextKey: string, serverUrl: string): SessionAssignment | null {
	const reader = openSessionAssignmentReader();
	try {
		return reader.get(contextKey, serverUrl);
	} finally {
		reader.close();
	}
}

function readAssignment(db: Database, contextKey: string, serverUrl: string): SessionAssignment | null {
	const row = db
		.query<{ config: string }, [string, string]>(
			"SELECT config FROM session_assignment WHERE context_key=? AND server_url=?",
		)
		.get(contextKey, serverUrl);
	return row ? (JSON.parse(row.config) as SessionAssignment) : null;
}

/** Assignment view over ReceiverStore's schema; shares its connection and transaction boundary. */
export class SessionStore {
	constructor(readonly receivers: ReceiverStore) {}
	close() {
		this.receivers.close();
	}
	get(contextKey: string, serverUrl: string): SessionAssignment | null {
		return readAssignment(this.receivers.db, contextKey, serverUrl);
	}
	private save(assignment: SessionAssignment) {
		this.receivers.db
			.query("INSERT OR REPLACE INTO session_assignment VALUES (?,?,?)")
			.run(assignment.context.key, assignment.serverUrl, JSON.stringify(assignment));
	}
	/** Selection and the submission transition are serialized by the same SQLite transaction. */
	select(selection: Selection): SessionAssignment {
		return this.receivers.db.transaction(() => this.selectLocked(selection)).immediate();
	}
	/** Publish the assignment and claim initial discovery atomically, before a channel can attach. */
	selectForSetup(selection: Selection) {
		return this.receivers.db
			.transaction(() => {
				const assignment = this.selectLocked(selection);
				const id = assignment.receiverId;
				const initialization =
					assignment.state === "active" &&
					assignment.preference === "auto" &&
					id &&
					!this.receivers.get(id).initialDone &&
					!this.receivers.worker(id)?.running
						? this.receivers.acquire(id)
						: undefined;
				return { assignment, initialization };
			})
			.immediate();
	}
	private selectLocked(selection: Selection): SessionAssignment {
		assertEndpointMatches(selection);
		const previous = this.get(selection.context.key, selection.serverUrl);
		const same = previous?.identityId === selection.identityId && previous.runtimeId === selection.runtimeId;
		const preference = selection.preference ?? previous?.preference ?? "auto";
		if (preference === "auto" && (!selection.endpoint || this.receivers.nativeChild(selection.context.key)))
			throw new CliError(
				"This context has no native delivery target. Use --receive manual.",
				"delivery_unsupported",
			);
		const switching = !same && previous ? this.stopPrevious(previous) : null;
		if (switching) return switching;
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
			createdAt: previous?.createdAt ?? Date.now(),
			updatedAt: Date.now(),
		};
		this.configureReceiver(assignment, selection);
		this.save(assignment);
		return assignment;
	}
	private stopPrevious(previous: SessionAssignment): SessionAssignment | null {
		if (!previous.receiverId) return null;
		this.receivers.assertNoReply(previous.receiverId);
		const pending = this.receivers.pending(previous.receiverId);
		if (pending && pending.phase !== "prepared")
			throw new CliError(
				"Receive or resolve the pending batch before switching identities. The current identity remains selected.",
				"identity_switch_pending",
			);
		if (this.receivers.worker(previous.receiverId)?.running) {
			const switching = { ...previous, state: "switching" as const, updatedAt: Date.now() };
			this.save(switching);
			this.receivers.disable(previous.receiverId, { state: "switching" });
			return switching;
		}
		this.receivers.disable(previous.receiverId, { state: "inactive" });
		return null;
	}
	private configureReceiver(assignment: SessionAssignment, selection: Selection) {
		if (selection.endpoint && assignment.preference !== "manual")
			assignment.receiverId = this.attach(assignment, selection.endpoint, selection.replay ?? false);
		if (!assignment.receiverId) return;
		if (assignment.preference !== "auto")
			this.receivers.disable(assignment.receiverId, { state: assignment.preference });
		else if (!this.receivers.get(assignment.receiverId).enabled) this.receivers.enable(assignment.receiverId);
	}

	private attach(assignment: SessionAssignment, endpoint: Endpoint, replay: boolean) {
		const index = [
			assignment.context.key,
			assignment.serverUrl,
			assignment.identityId,
			assignment.runtimeId,
		] as const;
		const matches = this.receivers.db
			.query<{ receiver_id: string }, [string, string, string]>(
				"SELECT receiver_id FROM assignment_receiver WHERE context_key=? AND server_url=? AND identity_id=?",
			)
			.all(assignment.context.key, assignment.serverUrl, assignment.identityId);
		if (matches.length > 1)
			throw new CliError(
				"Multiple delivery journals exist for this identity. Resolve their progress before selecting it.",
				"identity_switch_pending",
			);
		const old = matches[0];
		if (old) {
			const { receiver } = this.receivers.get(old.receiver_id);
			if (receiver.runtimeId !== assignment.runtimeId) {
				this.receivers.assertNoReply(receiver.id);
				const pending = this.receivers.pending(receiver.id);
				if (this.receivers.worker(receiver.id)?.running || (pending && pending.phase !== "prepared"))
					throw new CliError(
						"Stop the previous receiver and receive or resolve its pending batch before rotating credentials.",
						"identity_switch_pending",
					);
			}
			if (endpointKey(receiver.endpoint) !== endpointKey(endpoint) && this.receivers.worker(receiver.id)?.running)
				throw new CliError(
					"The previous native endpoint is still connected. Stop its receiver before reconnecting.",
					"identity_switch_pending",
				);
			const updated = {
				...receiver,
				runtimeId: assignment.runtimeId,
				endpoint,
				handle: assignment.handle,
				assignment: { contextKey: assignment.context.key, revision: assignment.revision },
			};
			this.receivers.db
				.query("UPDATE receiver SET config=?,endpoint_key=? WHERE id=?")
				.run(JSON.stringify(updated), endpointKey(endpoint), receiver.id);
			// Only unsent metadata changes on reactivation; IDs, message references, and positions stay intact.
			this.receivers.db
				.query(
					"UPDATE inbox SET envelope=json_set(envelope,'$.assignmentRevision',?) WHERE receiver_id=? AND phase='prepared'",
				)
				.run(assignment.revision, receiver.id);
			this.receivers.db.query("DELETE FROM assignment_receiver WHERE receiver_id=?").run(receiver.id);
			this.receivers.db.query("INSERT INTO assignment_receiver VALUES (?,?,?,?,?)").run(...index, receiver.id);
			return receiver.id;
		}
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
		this.receivers.db.query("INSERT INTO assignment_receiver VALUES (?,?,?,?,?)").run(...index, receiver.id);
		return receiver.id;
	}
	setPreference(contextKey: string, serverUrl: string, preference: ReceivePreference) {
		return this.receivers.db
			.transaction(() => {
				const current = this.get(contextKey, serverUrl);
				if (!current)
					throw new CliError("This context has no assigned identity. Run agent use.", "session_unassigned");
				if (current.state === "switching")
					throw new CliError("Complete the identity switch with agent use first.", "identity_switch_pending");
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
			})
			.immediate();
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
function assertEndpointMatches(selection: Selection) {
	if (selection.endpoint && !endpointMatches(selection.context, selection.endpoint))
		throw new CliError(
			"The native endpoint must belong to the exact calling context. Use --receive manual when unsupported.",
			"receiver_session_mismatch",
		);
}
export function openSessions() {
	return new SessionStore(new ReceiverStore(sessionDatabasePath()));
}
