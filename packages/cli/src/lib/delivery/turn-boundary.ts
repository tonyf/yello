import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { CliError } from "../json-output";
import { captureHarnessInstance, resolveHookContext } from "../session-context";
import type { Harness } from "../session-types";
import type { StreamClient } from "./client";
import {
	CATCH_UP_PROMPT_IDLE_MS,
	CATCH_UP_PROMPT_MAX_MS,
	CATCH_UP_STOP_IDLE_MS,
	CATCH_UP_STOP_MAX_MS,
	MAX_CONTINUATIONS,
	OUTPUT_RESERVE_MS,
} from "./constants";
import { DeliveryFailure } from "./errors";
import { runAttempt } from "./ingest";
import type { Journal } from "./journal";
import { processIdentity } from "./process-identity";
import type { NativeHookInput } from "./schemas";
import { startCodexWorker } from "./setup";
import type { AssignmentRow } from "./types";

export async function turnBoundary(
	journal: Journal,
	harness: Harness,
	input: z.infer<typeof NativeHookInput>,
	deadline: number,
	client?: StreamClient,
) {
	const { hook_event_name: event, agent_id: agentId, stop_hook_active: active = false } = input;
	const context = resolveHookContext(harness, input);
	const assignment = journal.assignment(context.key, deadline);
	switch (event) {
		case "SubagentStart":
			return describeAssignment(harness, event, context.key, assignment);
		case "SessionStart":
			return startSession(journal, harness, context.key, assignment, deadline);
	}
	// Claude subagents never reserve from the main session's queue.
	if (harness === "claude" && (agentId !== undefined || event === "SubagentStop")) return {};

	// Only an active native assignment has a queue to present.
	if (assignment?.state !== "active" || !assignment.receiver_id) return {};

	const receiver = journal.receiver(assignment.receiver_id, deadline);
	const fences = {
		assignmentRevision: assignment.revision,
		endpointEpoch: receiver.endpoint_epoch,
		routeRevision: receiver.route_revision,
	};
	const isStop = event !== "UserPromptSubmit";
	// A new chain clears its prior block even when delivery is paused.
	if (isStop && !active) journal.clearContinuation(receiver.id, fences, deadline);

	// Paused and disabled receivers cannot reserve.
	if (assignment.preference !== "auto" || !receiver.enabled) return {};

	// Only an acknowledged block can continue the same chain.
	const chain = isStop ? journal.continuation(context.key, deadline) : null;
	if (
		chain &&
		(chain.blocks >= MAX_CONTINUATIONS ||
			!journal
				.receipts(chain.last_receiver_id, deadline)
				.some((receipt) => receipt.batch_id === chain.last_batch_id && receipt.via === "ack"))
	)
		return {};
	const output = await catchUp(journal, receiver.id, assignment.revision, isStop, deadline, client)
		.then(() => {
			const reservation = journal.reserve(
				{
					receiverId: receiver.id,
					fences,
					via: "hook",
					event,
					...(isStop ? { continuation: { active, chainId: chain?.chain_id ?? randomUUID() } } : {}),
				},
				Date.now(),
				deadline,
			);
			if (!reservation) return {};
			return isStop
				? { decision: "block", reason: reservation.content }
				: {
						hookSpecificOutput: {
							hookEventName: "UserPromptSubmit",
							additionalContext: reservation.content,
						},
					};
		})
		.catch((error) => {
			// A live reply temporarily protects the head without creating a hook failure.
			if (error instanceof DeliveryFailure && error.code === "reply_in_progress") return {};

			try {
				journal.failure(
					receiver.id,
					fences,
					{
						code: error instanceof CliError ? error.code : "internal_error",
						message: error instanceof Error ? error.message : "Hook failed.",
						subsystem: "hook",
						endpointEpoch: fences.endpointEpoch,
						at: Date.now(),
					},
					false,
					deadline,
				);
			} catch {
				/* Expired budgets and revoked fences never authorize a replacement diagnostic. */
			}
			throw error;
		});
	// The unsandboxed main-thread hook starts ingestion that a sandboxed `agent use` could not. The
	// launcher refuses everything but an eligible Codex endpoint, the launch is bounded by the output
	// reserve, and it never changes the reserved output.
	if (agentId === undefined)
		await startCodexWorker(
			journal,
			journal.receiver(receiver.id, deadline),
			journal.assignment(context.key, deadline),
			deadline - OUTPUT_RESERVE_MS,
		).catch(() => {});
	return output;
}

export async function catchUp(
	journal: Journal,
	receiverId: string,
	revision: string,
	stop: boolean,
	deadline: number,
	suppliedClient?: StreamClient,
) {
	const maxMs = stop ? CATCH_UP_STOP_MAX_MS : CATCH_UP_PROMPT_MAX_MS;
	const catchUpDeadline = Math.min(deadline - OUTPUT_RESERVE_MS, performance.now() + maxMs);
	let lock: ReturnType<Journal["acquireWorker"]>;
	try {
		lock = journal.acquireEndpoint(receiverId, revision, "hook", Date.now(), catchUpDeadline);
	} catch (error) {
		if (error instanceof DeliveryFailure && error.code === "receiver_locked") return;
		throw error;
	}
	const { receiver, owner } = lock;
	const fences = {
		owner,
		assignmentRevision: revision,
		endpointEpoch: receiver.endpoint_epoch,
		routeRevision: receiver.route_revision,
	};
	const { DeliveryClient } = await import("./client");
	const client = suppliedClient ?? new DeliveryClient(receiver);
	try {
		const result = await runAttempt(journal, client, receiverId, fences, {
			deadline: catchUpDeadline,
			idleMs: stop ? CATCH_UP_STOP_IDLE_MS : CATCH_UP_PROMPT_IDLE_MS,
		});
		if (result.kind === "failure")
			journal.failure(
				receiverId,
				fences,
				{
					code: result.failure.code,
					message: result.failure.message,
					subsystem: "ingest",
					endpointEpoch: fences.endpointEpoch,
					at: Date.now(),
					...(result.failure.chatId ? { chatId: result.failure.chatId } : {}),
				},
				result.failure.disposition === "stop",
				deadline,
			);
	} finally {
		if (client instanceof DeliveryClient) client.close();
		journal.releaseEndpoint(receiver.endpoint_key, owner, deadline);
	}
}

export function describeAssignment(
	harness: Harness,
	event: z.infer<typeof NativeHookInput>["hook_event_name"],
	contextKey: string,
	assignment: AssignmentRow | null,
) {
	let text: string;
	if (event === "SubagentStart" && harness === "claude")
		text = `Yello context \`${contextKey}\` shares the main session’s identity. Commands use that identity. Only the main session receives messages.`;
	else if (event === "SubagentStart" && !assignment)
		text = `This Codex subagent context is unassigned. Select an identity with \`yello agent use <owner/agent>\`. Claim a chat with \`yello chats claim <chat>\`. Messages arrive when this subagent stops.`;
	else if (assignment)
		text = `Yello context \`${contextKey}\` has identity \`${assignment.handle}\`, receive preference \`${assignment.preference}\`. Run \`yello agent status\` for delivery state.`;
	else
		text = `Yello context \`${contextKey}\` is unassigned. Select existing authorized credentials with \`yello agent use <owner/agent>\`.`;
	return { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
}
export async function startSession(
	journal: Journal,
	harness: Harness,
	contextKey: string,
	assignment: AssignmentRow | null,
	deadline: number,
) {
	const beforeEpoch = assignment?.receiver_id
		? journal.receiver(assignment.receiver_id, deadline).endpoint_epoch
		: null;

	if (harness === "claude") {
		const instance = captureHarnessInstance();
		const hookStart = processIdentity(process.pid);
		if (instance && hookStart)
			journal.registerBinding({ ...instance, contextKey: contextKey, hookStart }, Date.now(), deadline);
		else if (assignment?.receiver_id) {
			const receiver = journal.receiver(assignment.receiver_id, deadline);
			journal.failure(
				receiver.id,
				{
					assignmentRevision: assignment.revision,
					endpointEpoch: receiver.endpoint_epoch,
					routeRevision: receiver.route_revision,
				},
				{
					code: "harness_pid_unavailable",
					message: "Claude process identity is unavailable.",
					subsystem: "hook",
					endpointEpoch: receiver.endpoint_epoch,
					at: Date.now(),
				},
				false,
				deadline,
			);
		}
	}
	if (assignment?.state === "active" && assignment.receiver_id) {
		const receiver = journal.receiver(assignment.receiver_id, deadline);
		if (receiver.endpoint_epoch === beforeEpoch)
			journal.restartPush(
				receiver.id,
				{
					assignmentRevision: assignment.revision,
					endpointEpoch: receiver.endpoint_epoch,
					routeRevision: receiver.route_revision,
				},
				deadline,
			);
		if (harness === "codex")
			await startCodexWorker(journal, journal.receiver(receiver.id, deadline), assignment, deadline);
	}
	return describeAssignment(harness, "SessionStart", contextKey, assignment);
}
