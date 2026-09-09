import type { DeliveryCursor } from "@yellobook/server/delivery-protocol";
import { resolveSessionContext } from "../session-context";
import { DeliveryClient, type StreamClient } from "./client";
import { SESSION_COMMAND_BUDGET_MS } from "./constants";
import { DeliveryFailure } from "./errors";
import type { Journal } from "./journal";
import type { ReceiverRow } from "./types";

export async function recoverSource(
	journal: Journal,
	input: {
		receiverId: string;
		chatId: string;
		resetToTail: boolean;
	},
	options: { contextKey?: string; deadline?: number; client?: StreamClient } = {},
) {
	const { receiverId, chatId, resetToTail } = input;
	const deadline = options.deadline ?? performance.now() + SESSION_COMMAND_BUDGET_MS;
	let lock: ReturnType<Journal["acquireWorker"]> | undefined;
	let client: StreamClient | undefined;
	try {
		const receiver = journal.receiver(receiverId, deadline);
		const selector = {
			contextKey: options.contextKey ?? resolveSessionContext().key,
			receiverId,
			batchId: "",
			revision: receiver.assignment_revision,
		};
		journal.validateRecovery(selector, deadline);
		if (receiver.enabled)
			throw new DeliveryFailure("Disable the receiver before source recovery.", "receiver_enabled", "stop");
		lock = journal.acquireEndpoint(receiverId, receiver.assignment_revision, "maintenance", Date.now(), deadline);
		const fences = {
			owner: lock.owner,
			assignmentRevision: lock.assignment.revision,
			endpointEpoch: lock.receiver.endpoint_epoch,
			routeRevision: lock.receiver.route_revision,
		};
		const cursor = journal.checkpoints(receiverId, deadline).checkpoints.find((source) => source.chatId === chatId);
		if (!cursor) throw new DeliveryFailure("Source checkpoint was not found.", "source_missing", "stop");
		let replacement: DeliveryCursor | null = null;
		if (resetToTail) {
			client = options.client ?? new DeliveryClient(receiver);
			replacement = await sourceTail(client, receiver, chatId, deadline);
		}
		// A recovered Claude context can regain a binding while the tail request is in flight.
		const { orphaned } = journal.recoverSource(selector, cursor, replacement, fences, deadline);
		const recovery = { chatId, ...(orphaned ? { orphaned: true } : {}) };
		if (!replacement) return { ...recovery, action: "removed" as const };
		return {
			...recovery,
			action: "reset" as const,
			generation: replacement.generation,
			position: replacement.position,
		};
	} finally {
		if (client instanceof DeliveryClient) client.close();
		if (lock)
			journal.releaseEndpoint(lock.receiver.endpoint_key, lock.owner, performance.now() + SESSION_COMMAND_BUDGET_MS);
	}
}

export function resolveBatch(
	journal: Journal,
	input: { receiverId: string; batchId: string; action: "received" | "retry" },
	options: { contextKey?: string; deadline?: number } = {},
) {
	const { receiverId, batchId, action } = input;
	const deadline = options.deadline ?? performance.now() + SESSION_COMMAND_BUDGET_MS;
	let lock: ReturnType<Journal["acquireWorker"]> | undefined;
	try {
		const receiver = journal.receiver(receiverId, deadline);
		const selector = {
			contextKey: options.contextKey ?? resolveSessionContext().key,
			receiverId,
			batchId,
			revision: receiver.assignment_revision,
		};
		journal.validateRecovery(selector, deadline);
		if (receiver.enabled)
			throw new DeliveryFailure("Disable the receiver before resolving a batch.", "receiver_enabled", "stop");
		lock = journal.acquireEndpoint(receiverId, receiver.assignment_revision, "maintenance", Date.now(), deadline);
		const result = journal.resolve(selector, lock.owner, action, Date.now(), deadline);
		return {
			batchId: result.batchId,
			action,
			...(result.orphaned ? { orphaned: true } : {}),
			message: "Already-accepted native output is not retracted.",
		};
	} finally {
		if (lock)
			journal.releaseEndpoint(lock.receiver.endpoint_key, lock.owner, performance.now() + SESSION_COMMAND_BUDGET_MS);
	}
}

async function sourceTail(client: StreamClient, receiver: ReceiverRow, chatId: string, deadline: number) {
	const { hello, sources } = await client.handshake({ start: "tail", checkpoints: [] }, { deadline });
	const replacement = sources.find((source) => source.chatId === chatId) ?? null;
	// Only the assigned identity can supply replacement source positions.
	if (hello.identityId !== receiver.identity_id || hello.runtimeId !== receiver.runtime_id)
		throw new DeliveryFailure("Handshake identifies another receiver.", "stream_contract_violation", "stop");

	// An absent source cannot be recreated from an incomplete handshake.
	if (replacement === null)
		throw new DeliveryFailure("Source is absent from the tail handshake.", "source_missing", "stop");
	return replacement;
}
