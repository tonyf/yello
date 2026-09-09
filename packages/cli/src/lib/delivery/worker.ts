import { chmodSync, existsSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DeliveryClient } from "./client";
import { CodexAdapter } from "./codex";
import { ENGINE_OPERATION_BUDGET_MS, WORKER_LOG_LIMIT_BYTES, WORKER_ORPHAN_MS } from "./constants";
import { configDirectory, DeliveryDatabase } from "./database";
import { ReceiverEngine } from "./engine";
import { DeliveryFailure } from "./errors";
import { Journal } from "./journal";
import type { Fences, ReceiverRow } from "./types";

export async function serveReceiver(receiverId: string) {
	const database = DeliveryDatabase.open({ mode: "write" });
	const journal = new Journal(database);
	const abort = new AbortController();
	const stop = () => abort.abort();
	let lock: ReturnType<Journal["acquireWorker"]> | undefined;
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	try {
		lock = journal.acquireWorker(receiverId, Date.now(), performance.now() + ENGINE_OPERATION_BUDGET_MS);
		const { owner } = lock;
		const logPath = join(configDirectory(), "delivery", `${lock.receiver.id}.log`);
		writeFileSync(logPath, "", { mode: 0o600 });
		chmodSync(logPath, 0o600);
		while (!abort.signal.aborted) {
			const deadline = performance.now() + ENGINE_OPERATION_BUDGET_MS;
			const receiver = journal.receiver(receiverId, deadline);
			const assignment = journal.assignment(receiver.context_key, deadline);
			// SessionStart can renew the epoch under the same owner, but never the selected revision.
			if (
				assignment?.state !== "active" ||
				assignment.revision !== lock.assignment.revision ||
				assignment.receiver_id !== receiverId ||
				assignment.preference !== "auto" ||
				!receiver.enabled ||
				receiver.push_unsupported
			)
				return;

			const fences = {
				owner,
				assignmentRevision: assignment.revision,
				endpointEpoch: receiver.endpoint_epoch,
				routeRevision: receiver.route_revision,
			};
			if (await runWorkerEpoch(journal, receiver, fences, logPath, abort)) return;
			const current = journal.receiver(receiverId, performance.now() + ENGINE_OPERATION_BUDGET_MS);
			if (current.endpoint_epoch === fences.endpointEpoch) return;
		}
	} catch (error) {
		// Revoked ownership is a normal worker exit and never authorizes a diagnostic write.
		switch (error instanceof DeliveryFailure && error.code) {
			case "owner_stale":
			case "binding_changed":
			case "assignment_changed":
				break;
			default:
				throw error;
		}
	} finally {
		stop();
		process.removeListener("SIGINT", stop);
		process.removeListener("SIGTERM", stop);
		try {
			if (lock)
				journal.releaseEndpoint(
					lock.receiver.endpoint_key,
					lock.owner,
					performance.now() + ENGINE_OPERATION_BUDGET_MS,
				);
		} finally {
			database.close();
		}
	}
}

async function runWorkerEpoch(
	journal: Journal,
	receiver: ReceiverRow,
	fences: Fences & { owner: string },
	logPath: string,
	abort: AbortController,
) {
	const receiverId = receiver.id;
	// A worker cannot acquire a channel's transport role.
	if (receiver.endpoint.harness !== "codex")
		throw new DeliveryFailure("Claude receivers run through hook channel.", "receiver_context_mismatch", "stop");
	const { threadId, socketPath } = receiver.endpoint;
	let missingSince: number | undefined;
	const client = new DeliveryClient(receiver);
	const engine = new ReceiverEngine({
		journal,
		receiverId,
		fences,
		client,
		signal: abort.signal,
		supervise: () => {
			if (statSync(logPath).size > WORKER_LOG_LIMIT_BYTES) truncateSync(logPath);
			if (socketPath && existsSync(socketPath)) missingSince = undefined;
			else missingSince ??= Date.now();
			return missingSince === undefined || Date.now() - missingSince < WORKER_ORPHAN_MS;
		},
		connect: async (options, disconnected) => {
			if (!socketPath) throw new DeliveryFailure("Codex socket is unavailable.", "codex_unavailable", "retry");
			const adapter = CodexAdapter.forSocket(threadId, socketPath, () => abort.abort(), disconnected);
			try {
				await adapter.attach(options);
				return adapter;
			} catch (error) {
				await adapter.close();
				throw error;
			}
		},
	});
	try {
		const terminal = await engine.run();
		if (terminal) {
			const { connectionGeneration: _connection, ...captured } = terminal.fences;
			journal.unsupportedPush(
				receiverId,
				captured,
				terminal.failure.message,
				Date.now(),
				performance.now() + ENGINE_OPERATION_BUDGET_MS,
			);
			return true;
		}
	} finally {
		client.close();
	}
	return false;
}
