import { homedir } from "node:os";
import { join } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { FileAgentStorage } from "@/lib/agent-storage";
import { YelloApi } from "@/lib/api";
import { createAgentAuthClient } from "@/lib/runtime";
import { ClaudeAdapter } from "./claude";
import { HttpDeliveryClient } from "./client";
import { CodexAdapter } from "./codex";
import { ReceiverEngine, runReceiver } from "./engine";
import { DeliveryFailure, failureDisposition } from "./errors";
import { ReceiverStore } from "./store";
import type { NativeAdapter, Pending, Receiver } from "./types";

export function deliveryDirectory() {
	return join(process.env.YELLO_CONFIG_DIR ?? join(homedir(), ".config", "yello"), "delivery");
}
export function openReceivers() {
	return new ReceiverStore(join(deliveryDirectory(), "receivers.sqlite"));
}

export async function credentials(receiver: Receiver) {
	const storage = new FileAgentStorage();
	if (!(await storage.getAgentConnection(receiver.runtimeId)))
		throw new DeliveryFailure(
			"The receiver's existing runtime credentials are unavailable.",
			"missing_credentials",
			"stop",
		);
	const auth = createAgentAuthClient(storage, {}, receiver.serverUrl);
	return {
		auth,
		client: new HttpDeliveryClient(receiver, auth),
		api: new YelloApi(receiver.serverUrl, auth, receiver.runtimeId),
	};
}

/** Reads only this journal's pending batch using the originally selected credentials. */
export async function readBatch(receiver: Receiver, pending: Pending) {
	if (pending.kind === "probe") return { probe: true, batchId: pending.id };
	const runtime = await credentials(receiver);
	try {
		const cursor = { ...pending.batch.source, position: pending.batch.start };
		await runtime.client.poll([cursor]); // Recheck membership and source generation before fetching bodies.
		const start = Number(pending.batch.start);
		const count = Number(BigInt(pending.batch.end) - BigInt(pending.batch.start));
		if (!Number.isSafeInteger(start) || !Number.isSafeInteger(count) || count < 1 || count > 32)
			throw new DeliveryFailure(
				"This batch exceeds the existing chat reader's numeric range.",
				"position_unsupported",
				"stop",
			);
		const page = await runtime.api.messages(cursor.chatId, start, count);
		await runtime.client.poll([cursor]);
		const messages = pending.batch.messages.map((reference) => {
			const record = page.data.find((record) => String(record.seqNum) === reference.position);
			if (
				record?.type !== "message" ||
				record.message.clientMessageId !== reference.messageId ||
				record.message.toAgentId !== receiver.identityId ||
				record.message.chatId !== cursor.chatId
			)
				throw new DeliveryFailure("The chat no longer contains the referenced message.", "source_changed", "stop");
			return record;
		});
		return { batchId: pending.id, identityId: receiver.identityId, chatId: cursor.chatId, messages };
	} finally {
		runtime.auth.destroy();
	}
}

export async function serveReceiver(store: ReceiverStore, id: string, channel: boolean) {
	const { receiver, enabled } = store.get(id);
	if (!enabled) throw new DeliveryFailure("Receiver is disabled. Resume it first.", "receiver_disabled", "stop");
	validateHarness(receiver, channel);
	const lock = store.acquire(id);
	const abort = new AbortController();
	const stop = () => abort.abort();
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	let runtime: Awaited<ReturnType<typeof credentials>> | undefined;
	let adapter: NativeAdapter | undefined;
	try {
		runtime = await credentials(receiver);
		await runtime.client.check();
		if (receiver.endpoint.harness === "codex")
			adapter = CodexAdapter.forSocket(receiver.endpoint.threadId, receiver.endpoint.socketPath);
		else {
			const client = runtime.client;
			const claude = new ClaudeAdapter({
				closed: stop,
				read: async (batchId) => {
					assertEnabled(store, id, lock.owner);
					const result = await readBatch(receiver, requirePending(store, id, batchId));
					assertEnabled(store, id, lock.owner);
					return result;
				},
				acknowledge: async (batchId) => {
					await client.check();
					assertEnabled(store, id, lock.owner);
					return { acknowledged: true, advanced: store.acknowledge(id, batchId) };
				},
			});
			adapter = claude;
			await claude.attach(new StdioServerTransport());
			process.stdin.once("end", stop);
		}
		store.status(id, { state: "connecting" });
		await runReceiver(
			new ReceiverEngine(store, id, lock.owner, runtime.client, adapter),
			() => store.get(id).enabled,
			abort.signal,
		);
	} catch (error) {
		const status = { state: "needs_attention", message: error instanceof Error ? error.message : String(error) };
		if (failureDisposition(error) === "stop") store.disable(id, status);
		else store.status(id, status);
		throw error;
	} finally {
		process.removeListener("SIGINT", stop);
		process.removeListener("SIGTERM", stop);
		process.stdin.removeListener("end", stop);
		try {
			await adapter?.close();
		} finally {
			runtime?.auth.destroy();
			if (abort.signal.aborted && store.get(id).enabled) store.status(id, { state: "stopped" });
			store.disconnect(id);
			lock.release();
		}
	}
}

function validateHarness(receiver: Receiver, channel: boolean) {
	if (channel !== (receiver.endpoint.harness === "claude"))
		throw new DeliveryFailure(
			"Use channel for Claude receivers and run for Codex receivers.",
			"receiver_harness_mismatch",
			"stop",
		);
	if (
		receiver.endpoint.harness === "claude" &&
		process.env.CLAUDE_CODE_SESSION_ID &&
		process.env.CLAUDE_CODE_SESSION_ID !== receiver.endpoint.sessionId
	)
		throw new DeliveryFailure(
			"The Claude session does not match this receiver.",
			"receiver_session_mismatch",
			"stop",
		);
}

function assertEnabled(store: ReceiverStore, id: string, owner: string) {
	if (!store.assertWorker(id, owner)) throw new DeliveryFailure("Receiver is disabled.", "receiver_disabled", "stop");
}
export function requirePending(store: ReceiverStore, id: string, batchId: string) {
	const pending = store.pending(id);
	if (!pending || pending.id !== batchId)
		throw new DeliveryFailure(
			"Batch does not belong to this receiver's pending delivery.",
			"receiver_batch_mismatch",
			"stop",
		);
	return pending;
}
