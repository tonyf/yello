import type { Database } from "bun:sqlite";
import type { SessionAssignment } from "@/lib/session-types";

/** The assignment row is read by both stores inside their own transactions, so it lives outside either. */
export function readAssignment(handle: Database, contextKey: string, serverUrl: string): SessionAssignment | null {
	const row = handle
		.query<{ config: string }, [string, string]>(
			"SELECT config FROM session_assignment WHERE context_key=? AND server_url=?",
		)
		.get(contextKey, serverUrl);
	return row ? (JSON.parse(row.config) as SessionAssignment) : null;
}

export function writeAssignment(handle: Database, assignment: SessionAssignment) {
	handle
		.query("INSERT OR REPLACE INTO session_assignment VALUES (?,?,?)")
		.run(assignment.context.key, assignment.serverUrl, JSON.stringify(assignment));
}
