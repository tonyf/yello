import type { FileAgentStorage } from "./agent-storage";
import { SESSION_COMMAND_BUDGET_MS } from "./delivery/constants";
import { DeliveryDatabase } from "./delivery/database";
import { Journal } from "./delivery/journal";
import type { AssignmentRow } from "./delivery/types";
import { type AgentTarget, parseAgentHandle } from "./identity";
import { CliError } from "./json-output";
import { recoverTransition } from "./transitions";

let assignmentReadOnly = false;
export function setAssignmentReadOnly(readOnly: boolean) {
	assignmentReadOnly = readOnly;
}

export function serverMismatch(assignment: AssignmentRow, serverUrl: string): string | null {
	if (serverUrl === assignment.server_url) return null;
	return `server_mismatch: This context is assigned on ${assignment.server_url}, but YELLO_SERVER_URL selects ${serverUrl}. Run yello agent use ${assignment.handle} under the new environment to move the context, or set YELLO_SERVER_URL=${assignment.server_url} for this command.`;
}

/** Explicit identities and human commands never resolve through an assignment. */
export function assignedAgent(target: AgentTarget, serverUrl: string, storage: FileAgentStorage) {
	if (target.kind !== "agent-session") return { target, assignment: null };

	let database = DeliveryDatabase.open({ mode: "read" });
	const deadline = performance.now() + SESSION_COMMAND_BUDGET_MS;
	try {
		let journal = new Journal(database);
		const current = journal.assignment(target.key, deadline);
		// Unassigned contexts retain the existing provisioning lookup.
		if (!current) return { target, assignment: null };

		const mismatch = serverMismatch(current, serverUrl);
		// Mutating commands cannot silently follow an environment origin change.
		if (mismatch && !assignmentReadOnly) throw new CliError(mismatch, "server_mismatch");

		// Observation uses the assigned origin and explains the mismatch.
		if (mismatch) process.stderr.write(`Warning: ${mismatch}\n`);

		let assignment = current;
		if (current.state === "transitioning" && !assignmentReadOnly) {
			database.close();
			database = DeliveryDatabase.open({ mode: "write" });
			journal = new Journal(database);
			const recovered = recoverTransition(journal, target.key, deadline);
			// Concurrent removal cannot fall through to provisioning credentials.
			if (!recovered) throw new CliError("Assignment changed.", "assignment_changed");
			assignment = recovered;
		}

		// Read-only commands expose pending intent without applying it.
		if (assignment.state === "transitioning")
			process.stderr.write(
				`pending: identity_switch_pending transitionId=${assignment.transition.id} ageMs=${Math.max(0, Date.now() - assignment.transition.startedAt)}\n`,
			);

		const recoveredMismatch = serverMismatch(assignment, serverUrl);
		// Recovery can select a different origin through persisted identity intent.
		if (recoveredMismatch && !assignmentReadOnly) throw new CliError(recoveredMismatch, "server_mismatch");

		const identities = storage.listIdentities(assignment.server_url);
		const saved = identities.find(
			({ profileId, agentId }) => profileId === assignment.identity_id && agentId === assignment.runtime_id,
		);
		// Ordinary commands cannot operate without the assigned identity's credentials.
		if (!identities.some(({ profileId }) => profileId === assignment.identity_id))
			throw new CliError(
				"The assigned identity's credentials are unavailable. Authorize its handle, then run agent use.",
				"missing_credentials",
			);

		// A replacement runtime requires an explicit agent use transition.
		if (!saved)
			throw new CliError(
				"The identity now has different runtime credentials. Run agent use to select them.",
				"identity_mismatch",
			);

		const selected = parseAgentHandle(saved.handle);
		const resolved: AgentTarget = {
			kind: "named-agent",
			key: `identity:${selected.handle}`,
			source: "identity",
			selected,
		};
		return { target: resolved, assignment };
	} finally {
		database.close();
	}
}

export function assignedAuthTarget(target: AgentTarget, serverUrl: string, storage: FileAgentStorage): AgentTarget {
	// Explicit identities must not inherit an unrelated context assignment.
	if (target.kind !== "agent-session") return target;

	let database = DeliveryDatabase.open({ mode: "read" });
	const deadline = performance.now() + SESSION_COMMAND_BUDGET_MS;
	try {
		let journal = new Journal(database);
		let assignment = journal.assignment(target.key, deadline);
		// Unassigned contexts retain provisioning-based authentication.
		if (!assignment) return target;

		const mismatch = serverMismatch(assignment, serverUrl);
		// Authentication cannot silently move the context to another server.
		if (mismatch) throw new CliError(mismatch, "server_mismatch");

		if (assignment.state === "transitioning") {
			database.close();
			database = DeliveryDatabase.open({ mode: "write" });
			journal = new Journal(database);
			assignment = recoverTransition(journal, target.key, deadline);
			// Recovery must retain a selected identity before authorization starts.
			if (!assignment) throw new CliError("Assignment changed.", "assignment_changed");
		}
		const recoveredMismatch = serverMismatch(assignment, serverUrl);
		// Persisted transition intent can select a different origin.
		if (recoveredMismatch) throw new CliError(recoveredMismatch, "server_mismatch");

		const identities = storage.listIdentities(assignment.server_url);
		const saved = identities.find(
			({ profileId, agentId }) => profileId === assignment.identity_id && agentId === assignment.runtime_id,
		);
		// Missing credentials can be restored, but rotated credentials require agent use.
		if (!saved && identities.some(({ profileId }) => profileId === assignment.identity_id))
			throw new CliError("Run agent use to select the replacement runtime.", "identity_mismatch");

		const selected = parseAgentHandle(saved?.handle ?? assignment.handle);
		return { kind: "named-agent", key: `identity:${selected.handle}`, source: "identity", selected };
	} finally {
		database.close();
	}
}
