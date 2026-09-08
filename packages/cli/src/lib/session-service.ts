import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { FileAgentStorage } from "./agent-storage";
import { DeliveryClient } from "./delivery/client";
import { CATCH_UP_STOP_MAX_MS, SESSION_COMMAND_BUDGET_MS } from "./delivery/constants";
import { DeliveryDatabase } from "./delivery/database";
import { canonicalSocketPath, endpointKey } from "./delivery/endpoint";
import { DeliveryFailure } from "./delivery/errors";
import { runAttempt } from "./delivery/ingest";
import { Journal } from "./delivery/journal";
import { claudeConfiguration, startCodexWorker } from "./delivery/setup";
import { receiverView } from "./delivery/status";
import type { Endpoint, Transition } from "./delivery/types";
import { parseAgentHandle } from "./identity";
import { CliError } from "./json-output";
import { getServerUrl } from "./runtime";
import { serverMismatch } from "./session-auth";
import { resolveSessionContext } from "./session-context";
import type { SessionContext, SessionView } from "./session-types";
import { recoverTransition, transitionAssignment } from "./transitions";

function readSessionView(journal: Journal, context: SessionContext, deadline: number): SessionView {
	const input =
		context.harness === "standalone"
			? undefined
			: journal
					.statusInputs(deadline)
					.find(
						({ receiver, assignment }) =>
							receiver.context_key === context.key && receiver.id === assignment?.receiver_id,
					);
	const assignment = input?.assignment ?? journal.assignment(context.key, deadline);
	const warning = assignment ? serverMismatch(assignment, getServerUrl()) : null;
	const configuration =
		input?.receiver.endpoint.harness === "claude" ? claudeConfiguration(input.receiver, false) : null;
	return {
		context,
		assignment: assignment
			? {
					serverUrl: assignment.server_url,
					identityId: assignment.identity_id,
					handle: assignment.handle,
					revision: assignment.revision,
					preference: assignment.preference,
					state: assignment.state,
				}
			: null,
		...(input ? { receiver: receiverView(input) } : {}),
		...(configuration ? { resumeCommand: configuration.resumeCommand } : {}),
		warnings: [
			...(warning ? [warning] : []),
			...(assignment?.state === "transitioning" && !input
				? [
						`pending: identity_switch_pending transitionId=${assignment.transition.id} ageMs=${Math.max(0, Date.now() - assignment.transition.startedAt)}`,
					]
				: []),
		],
	};
}

export function sessionStatus(session?: string): SessionView {
	const context = resolveSessionContext(session);
	const database = DeliveryDatabase.open({ mode: "read" });
	try {
		return readSessionView(new Journal(database), context, performance.now() + SESSION_COMMAND_BUDGET_MS);
	} finally {
		database.close();
	}
}

export async function selectSession(
	handle: string,
	options: { session?: string; receive?: string; socket?: string; replay?: boolean } = {},
): Promise<SessionView> {
	const { session, receive, socket, replay = false } = options;
	const context = resolveSessionContext(session);
	// Reject unsupported policy before loading credentials or changing assignment state.
	if (receive !== undefined && receive !== "auto" && receive !== "paused" && receive !== "manual")
		throw new CliError("Use --receive auto, paused, or manual.", "invalid_arguments");

	// Explicit contexts have no native delivery endpoint.
	if (context.harness === "standalone" && receive !== undefined && receive !== "manual")
		throw new CliError("Explicit contexts require manual delivery.", "receiver_manual");

	const requested = context.harness === "standalone" ? "manual" : receive;

	const serverUrl = getServerUrl();
	const storage = new FileAgentStorage();
	const selected = storage.getIdentity(parseAgentHandle(handle).handle, serverUrl);
	// Only credentials authorized on the requested origin can become the target.
	if (!selected?.profileId || !(await storage.getAgentConnection(selected.agentId)))
		throw new CliError(`No authorized credentials are saved for ${handle} on ${serverUrl}.`, "unknown_identity");

	const database = DeliveryDatabase.open({ mode: "write" });
	const deadline = performance.now() + SESSION_COMMAND_BUDGET_MS;
	let endpointBusy = false;
	try {
		const journal = new Journal(database);
		const current = recoverTransition(journal, context.key, deadline);
		const previous = current?.receiver_id ? journal.receiver(current.receiver_id, deadline) : undefined;
		let endpoint: Endpoint | null = null;
		if (context.harness === "claude") endpoint = { harness: "claude", sessionId: context.sessionId };
		if (context.harness === "codex") {
			const defaultPath = join(
				process.env.CODEX_HOME ?? join(homedir(), ".codex"),
				"app-server-control",
				"app-server-control.sock",
			);
			const path =
				socket ??
				(previous?.endpoint.harness === "codex" ? previous.endpoint.socketPath : null) ??
				(existsSync(defaultPath) ? defaultPath : null);
			endpoint = {
				harness: "codex",
				threadId: context.sessionId,
				socketPath: path === null ? null : canonicalSocketPath(path),
			};
		}
		const target: Transition["target"] = {
			serverUrl,
			identityId: selected.profileId,
			runtimeId: selected.agentId,
			handle: selected.handle,
			preference: requested ?? current?.preference ?? "auto",
			endpoint,
			replay,
		};
		// Journal.enter enforces replay for historical targets. This guard covers the no-difference path.
		if (replay && previous?.server_url === serverUrl && previous.identity_id === target.identityId)
			throw new CliError("Replay requires a new receiver.", "replay_requires_new_receiver");
		const targetEndpointKey = endpoint ? endpointKey(endpoint) : null;

		let kind: Transition["kind"] | null = null;
		switch (true) {
			case !current || current.server_url !== serverUrl || current.identity_id !== target.identityId:
				kind = "identity";
				break;
			case current?.runtime_id !== target.runtimeId:
				kind = "runtime";
				break;
			case (previous?.endpoint_key ?? null) !== targetEndpointKey:
				kind = "endpoint";
				break;
			case current?.preference !== target.preference:
				kind = "preference";
		}
		// A renamed handle refreshes metadata without revoking existing selectors.
		if (current && !kind && current.handle !== target.handle)
			journal.refreshHandle(
				context.key,
				current.revision,
				target.identityId,
				target.runtimeId,
				target.handle,
				Date.now(),
				deadline,
			);

		// A no-difference selection preserves epochs and existing failure evidence.
		if (!kind) return readSessionView(journal, context, deadline);
		const finalized = await transitionAssignment(journal, context.key, current, kind, target, deadline);
		endpointBusy = finalized.endpointBusy;
		const receiverId = finalized.assignment.receiver_id;
		await startAssignedReceiver(journal, receiverId, deadline, true);
		const view = readSessionView(journal, context, deadline);
		if (endpointBusy) view.warnings.push("endpoint_busy");
		return view;
	} finally {
		database.close();
	}
}

/** Agent use and resume share post-finalize setup, always rechecking the selected assignment. */
export async function startAssignedReceiver(journal: Journal, id: string | null, deadline: number, baseline: boolean) {
	// Explicit contexts have no receiver to start.
	if (!id) return;

	let receiver = journal.receiver(id, deadline);
	const assignment = journal.assignment(receiver.context_key, deadline);
	// Only the finalized selection may own this receiver's startup.
	if (
		assignment?.state !== "active" ||
		assignment.receiver_id !== id ||
		assignment.revision !== receiver.assignment_revision
	)
		return;

	if (receiver.endpoint.harness === "claude") claudeConfiguration(receiver);

	// Paused or disabled receivers retain their queues without starting an owner.
	if (assignment.preference !== "auto" || !receiver.enabled) return;

	// Resume and initialized receivers do not repeat the baseline handshake.
	if (!baseline || receiver.baseline_at !== null) return startCodexWorker(journal, receiver, assignment, deadline);

	// SQLite work must share the catch-up bound, including lock acquisition.
	const baselineDeadline = Math.min(deadline, performance.now() + CATCH_UP_STOP_MAX_MS);
	const lock = journal.acquireEndpoint(id, assignment.revision, "maintenance", Date.now(), baselineDeadline);
	receiver = lock.receiver;
	const fences = {
		owner: lock.owner,
		assignmentRevision: assignment.revision,
		endpointEpoch: receiver.endpoint_epoch,
		routeRevision: receiver.route_revision,
	};
	const client = new DeliveryClient(receiver);
	try {
		const outcome = await runAttempt(journal, client, id, fences, {
			deadline: baselineDeadline,
			untilInitialized: true,
		});
		receiver = journal.receiver(id, deadline);
		const failure =
			outcome.kind === "failure"
				? outcome.failure
				: receiver.baseline_at === null
					? new DeliveryFailure("Initial delivery baseline timed out.", "request_timeout", "retry")
					: null;
		if (failure)
			journal.failure(
				id,
				fences,
				{
					code: failure.code,
					message: failure.message,
					subsystem: "ingest",
					endpointEpoch: receiver.endpoint_epoch,
					at: Date.now(),
					...(failure.chatId ? { chatId: failure.chatId } : {}),
				},
				failure.disposition === "stop",
				deadline,
			);
	} finally {
		client.close();
		journal.releaseEndpoint(lock.receiver.endpoint_key, lock.owner, deadline);
	}
	// Baseline I/O yields to commands that can disable or replace this assignment.
	receiver = journal.receiver(id, deadline);
	const selectedAssignment = journal.assignment(receiver.context_key, deadline);
	await startCodexWorker(journal, receiver, selectedAssignment, deadline);
}

export async function changeReceiverPreference(receiverId: string, preference: "auto" | "paused", session?: string) {
	const context = resolveSessionContext(session);
	const database = DeliveryDatabase.open({ mode: "write" });
	const deadline = performance.now() + SESSION_COMMAND_BUDGET_MS;
	let endpointBusy = false;
	try {
		const journal = new Journal(database);
		let current = journal.assignment(context.key, deadline);
		// A receiver selector cannot change another context's policy.
		if (current?.receiver_id !== receiverId)
			throw new CliError("This receiver is not selected by the current context.", "receiver_context_mismatch");

		const mismatch = serverMismatch(current, getServerUrl());
		// Policy changes cannot silently follow an environment origin change.
		if (mismatch) throw new CliError(mismatch, "server_mismatch");

		if (preference === "paused" && current.state === "transitioning") {
			journal.pendingDisable(context.key, Date.now(), deadline);
		} else {
			current = recoverTransition(journal, context.key, deadline);
			// Recovery may have selected a different receiver.
			if (current?.receiver_id !== receiverId)
				throw new CliError("The selected receiver changed during recovery.", "receiver_context_mismatch");

			const recoveredMismatch = serverMismatch(current, getServerUrl());
			// Recovered identity intent may select another origin.
			if (recoveredMismatch) throw new CliError(recoveredMismatch, "server_mismatch");
			const receiver = journal.receiver(receiverId, deadline);
			// Even auto to auto is a transition: resume clears failure and restarts the owner.
			const finalized = await transitionAssignment(
				journal,
				context.key,
				current,
				"preference",
				{
					serverUrl: current.server_url,
					identityId: current.identity_id,
					runtimeId: current.runtime_id,
					handle: current.handle,
					preference,
					endpoint: receiver.endpoint,
					replay: false,
				},
				deadline,
			);
			endpointBusy = finalized.endpointBusy;
			if (preference === "auto") await startAssignedReceiver(journal, receiverId, deadline, false);
		}
		const input = journal.statusInputs(deadline).find(({ receiver }) => receiver.id === receiverId);
		// A concurrently removed receiver cannot produce a success view.
		if (!input) throw new CliError("Receiver disappeared.", "receiver_not_found");
		const view = receiverView(input);
		if (endpointBusy) view.code = "endpoint_busy";
		return view;
	} finally {
		database.close();
	}
}
