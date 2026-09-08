import { FileAgentStorage } from "@/lib/agent-storage";
import { YelloApi } from "@/lib/api";
import { createAgentAuthClient } from "@/lib/runtime";
import { HttpDeliveryClient } from "./client";
import { CodexAdapter } from "./codex";
import { ReceiverEngine, runReceiver } from "./engine";
import { DeliveryFailure, disposition, failureMessage } from "./errors";
import type { ReceiverStore } from "./receiver-store";
import type { Queued, Receiver } from "./types";

/** The receiver's originally selected runtime credentials, independent of the caller's current selection. */
export async function credentials(receiver: Receiver) {
	const storage = new FileAgentStorage();
	if (!(await storage.getAgentConnection(receiver.runtimeId)))
		throw new DeliveryFailure("The receiver's runtime credentials are unavailable.", "missing_credentials", "stop");
	const auth = createAgentAuthClient(storage, {}, receiver.serverUrl);
	const client = new HttpDeliveryClient(receiver, auth);
	return {
		auth,
		client,
		api: new YelloApi(receiver.serverUrl, auth, receiver.runtimeId),
		close: () => {
			client.close();
			auth.destroy();
		},
	};
}
export type Credentials = Awaited<ReturnType<typeof credentials>>;

/** Fetch the bodies behind a queued batch, revalidating the source before and after the read. */
export async function readBatch(receiver: Receiver, head: Queued) {
	if (head.kind === "probe") return { probe: true, batchId: head.id };
	const runtime = await credentials(receiver);
	try {
		const cursor = { ...head.batch.source, position: head.batch.start };
		await runtime.client.validate(cursor);
		const start = Number(head.batch.start);
		const count = Number(BigInt(head.batch.end) - BigInt(head.batch.start));
		if (!Number.isSafeInteger(start) || !Number.isSafeInteger(count) || count < 1 || count > 32)
			throw new DeliveryFailure(
				"This batch exceeds the chat reader's numeric range.",
				"position_unsupported",
				"stop",
			);
		const page = await runtime.api.messages(cursor.chatId, start, count);
		await runtime.client.validate(cursor);
		const messages = head.batch.messages.map((reference) => {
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
		return { batchId: head.id, identityId: receiver.identityId, chatId: cursor.chatId, messages };
	} finally {
		runtime.close();
	}
}

/** Foreground Codex worker: owns the endpoint lock, the stream, and the push connection until stopped. */
export async function serveReceiver(store: ReceiverStore, id: string) {
	const { receiver, enabled } = store.get(id);
	if (!enabled) throw new DeliveryFailure("Receiver is disabled. Resume it first.", "receiver_disabled", "stop");
	if (receiver.endpoint.harness !== "codex")
		throw new DeliveryFailure("Claude sessions are served by hook channel.", "receiver_harness_mismatch", "stop");
	const lock = store.acquire(id);
	const abort = new AbortController();
	const stop = () => abort.abort();
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	let runtime: Credentials | undefined;
	const adapter = CodexAdapter.forSocket(receiver.endpoint.threadId, receiver.endpoint.socketPath);
	try {
		runtime = await credentials(receiver);
		store.status(id, { state: "connecting" });
		const engine = new ReceiverEngine(store, id, lock.owner, runtime.client, adapter);
		abort.signal.addEventListener(
			"abort",
			() => {
				engine.close();
				void adapter.close().catch(() => {});
			},
			{ once: true },
		);
		// A lost lock means another worker now serves this endpoint; leave quietly.
		await runReceiver(engine, () => store.get(id).enabled && store.ownsWorker(id, lock.owner), abort.signal);
	} catch (error) {
		if (error instanceof DeliveryFailure && error.code === "delivery_unsupported") {
			// A Codex subagent thread cannot accept pushed input; hooks keep serving it at turn boundaries.
			store.status(id, { state: "idle", code: "codex_push_unsupported", message: error.message });
			return;
		}
		const status = { state: "needs_attention", message: failureMessage(error) };
		if (disposition(error) === "stop") store.disable(id, status);
		else store.status(id, status);
		throw error;
	} finally {
		process.removeListener("SIGINT", stop);
		process.removeListener("SIGTERM", stop);
		await adapter.close().catch(() => {});
		runtime?.close();
		if (abort.signal.aborted && store.get(id).enabled) store.status(id, { state: "stopped" });
		store.disconnect(id);
		lock.release();
	}
}
