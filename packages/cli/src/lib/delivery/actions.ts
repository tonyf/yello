import { createHash } from "node:crypto";
import { parseChatRecord } from "@yellobook/server/chat-protocol";
import { FileAgentStorage } from "../agent-storage";
import { CliError } from "../json-output";
import { createAgentAuthClient } from "../runtime";
import { bounded, boundedJson, DeliveryClient, type StreamClient } from "./client";
import { OUTPUT_RESERVE_MS, SESSION_COMMAND_BUDGET_MS, TICK_BUSY_MS } from "./constants";
import { DeliveryFailure } from "./errors";
import type { Journal } from "./journal";
import { ActionHttpError, HistoryRecord, MessageHistory, ReplyResult } from "./schemas";
import type { ActionFences, Fences, InboxRow, ReceiverRow, Selector } from "./types";

export type ActionOptions = {
	deadline?: number;
	signal?: AbortSignal;
	verify?: () => void;
	fences?: ActionFences;
	client?: StreamClient;
	credentials?: () => Promise<string>;
	fetcher?: typeof fetch;
};

export class DeliveryActions {
	private readonly deadline: number;
	constructor(
		private readonly journal: Journal,
		private readonly options: ActionOptions = {},
	) {
		this.deadline = options.deadline ?? performance.now() + SESSION_COMMAND_BUDGET_MS;
	}

	ack(selector: Selector) {
		this.options.signal?.throwIfAborted();
		this.options.verify?.();
		return this.journal.ack(selector, Date.now(), this.deadline, this.options.fences);
	}

	async read(selector: Selector) {
		this.options.signal?.throwIfAborted();
		this.options.verify?.();
		const { receiver, head, fences } = this.journal.validateSelector(selector, this.deadline, this.options.fences);
		const client = this.options.client ?? new DeliveryClient(receiver);
		try {
			await this.handshake(client, receiver, head, selector, fences);
			const records = MessageHistory.parse(
				await this.request(
					receiver,
					selector,
					fences,
					`/api/chats/${encodeURIComponent(head.chat_id)}/messages?startIdx=${head.start}&limit=1`,
				),
			);
			const decoded = records.data.flatMap((value) => {
				const parsed = HistoryRecord.safeParse(value);
				return parsed.success ? [parseChatRecord(parsed.data.seqNum, parsed.data.body)] : [];
			});
			const messages = head.batch.messages.map((reference) => {
				const match = decoded.find(
					(record) =>
						record.type === "message" &&
						String(record.seqNum) === reference.position &&
						record.message.chatId === head.chat_id &&
						record.message.clientMessageId === reference.messageId &&
						record.message.fromAgentId === reference.fromAgentId &&
						record.message.toAgentId === reference.toAgentId &&
						record.message.signature.createdAt === reference.createdAt &&
						record.message.toAgentId === receiver.identity_id,
				);
				const body = match?.type === "message" ? match.message.content : null;
				return {
					position: reference.position,
					messageId: reference.messageId,
					fromAgentId: reference.fromAgentId,
					createdAt: reference.createdAt,
					body,
					...(body === null ? { reason: "body_unavailable" as const } : {}),
				};
			});
			await this.handshake(client, receiver, head, selector, fences);
			this.recheck(selector, fences);
			return {
				batchId: head.id,
				receiverId: receiver.id,
				chatId: head.chat_id,
				generation: head.generation,
				redelivery: head.offers > 1,
				messages,
			};
		} finally {
			if (client instanceof DeliveryClient) client.close();
		}
	}

	async reply(selector: Selector, content: string) {
		this.options.signal?.throwIfAborted();
		this.options.verify?.();
		const { owner, head, fences } = this.journal.acquireReply(
			selector,
			Date.now(),
			this.deadline,
			this.options.fences,
		);
		let client: StreamClient | undefined;
		let released = false;
		try {
			const receiver = this.journal.receiver(selector.receiverId, this.deadline);
			client = this.options.client ?? new DeliveryClient(receiver);
			await this.handshake(client, receiver, head, selector, fences);
			// Replies must survive receiver transfers and receipt deletion.
			const clientMessageId = createHash("sha256")
				.update(
					JSON.stringify([
						"yello.reply.v3",
						receiver.identity_id,
						head.chat_id,
						head.generation,
						head.start,
						content,
					]),
				)
				.digest("hex");
			const response = ReplyResult.parse(
				await this.request(receiver, selector, fences, `/api/chats/${encodeURIComponent(head.chat_id)}/messages`, {
					content,
					clientMessageId,
				}),
			);
			this.recheck(selector, fences);
			this.journal.finishReply(selector, owner, fences, this.deadline);
			released = true;
			return {
				batchId: head.id,
				messageId: response.message.clientMessageId,
				clientMessageId,
				duplicate: response.duplicate,
			};
		} catch (error) {
			// Cleanup authority is the owner token even if cancellation revoked the action's fences.
			const cleanupDeadline = performance.now() + SESSION_COMMAND_BUDGET_MS;
			while (!released) {
				try {
					this.journal.releaseReply(selector.receiverId, selector.batchId, owner, cleanupDeadline);
					released = true;
				} catch (cleanupError) {
					if (
						!(cleanupError instanceof DeliveryFailure) ||
						cleanupError.code !== "journal_busy" ||
						performance.now() + OUTPUT_RESERVE_MS >= cleanupDeadline
					)
						throw cleanupError;
					await Bun.sleep(TICK_BUSY_MS);
				}
			}
			throw error;
		} finally {
			if (client instanceof DeliveryClient) client.close();
		}
	}

	private recheck(selector: Selector, fences: Fences) {
		this.options.signal?.throwIfAborted();
		try {
			this.options.verify?.();
			this.journal.validateSelector(selector, this.deadline, fences);
		} catch (error) {
			if (
				error instanceof CliError &&
				[
					"owner_stale",
					"binding_changed",
					"channel_unbound",
					"routes_changed",
					"assignment_changed",
					"assignment_transitioning",
					"receiver_manual",
					"receiver_context_mismatch",
					"batch_unknown",
					"batch_mismatch",
					"batch_not_offered",
				].includes(error.code)
			)
				throw new DeliveryFailure("Assignment changed during the action.", "assignment_changed", "stop");
			throw error;
		}
	}

	private async handshake(
		client: StreamClient,
		receiver: ReceiverRow,
		head: InboxRow,
		selector: Selector,
		fences: Fences,
	) {
		const result = await client.handshake(this.journal.checkpoints(receiver.id, this.deadline), {
			deadline: this.deadline - OUTPUT_RESERVE_MS,
			signal: this.options.signal,
		});
		this.recheck(selector, fences);
		if (result.hello.identityId !== receiver.identity_id || result.hello.runtimeId !== receiver.runtime_id)
			throw new DeliveryFailure("Handshake identifies another receiver.", "stream_contract_violation", "stop");
		if (result.sources.find((source) => source.chatId === head.chat_id)?.generation !== head.generation)
			throw new DeliveryFailure("The reserved source generation changed.", "source_changed", "stop");
	}

	private async request(
		receiver: ReceiverRow,
		selector: Selector,
		fences: Fences,
		path: string,
		body?: { content: string; clientMessageId: string },
	) {
		const abort = new AbortController();
		const cancel = () => abort.abort();
		this.options.signal?.addEventListener("abort", cancel, { once: true });
		if (this.options.signal?.aborted) cancel();
		const auth = createAgentAuthClient(new FileAgentStorage(), {}, receiver.server_url);
		const capabilities = body ? ["chats:send"] : ["chats:read"];
		const method = body ? "POST" : "GET";
		const payload = body ? JSON.stringify(body) : undefined;
		const credentials =
			this.options.credentials ??
			(async () => (await auth.signJwt({ agentId: receiver.runtime_id, capabilities })).token);
		try {
			return await bounded(abort, this.deadline - OUTPUT_RESERVE_MS, async () => {
				const token = await credentials();
				abort.signal.throwIfAborted();
				this.recheck(selector, fences);
				const response = await (this.options.fetcher ?? fetch)(`${receiver.server_url}${path}`, {
					method,
					redirect: "manual",
					signal: abort.signal,
					headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
					body: payload,
				}).catch((error) => {
					if (error instanceof CliError) throw error;
					throw new DeliveryFailure("Message request failed.", "delivery_unavailable", "retry");
				});
				const data: unknown = await (response.ok ? response.json() : boundedJson(response)).catch((error) => {
					if (error instanceof SyntaxError) return {};
					if (error instanceof CliError) throw error;
					throw new DeliveryFailure("Message response could not be read.", "delivery_unavailable", "retry");
				});
				// Server and transport failures retain their own codes across lifecycle changes.
				if (response.ok) {
					this.recheck(selector, fences);
					return data;
				}
				const parsed = ActionHttpError.safeParse(data);
				const failure = parsed.success ? parsed.data : {};
				const code =
					response.status === 409 && failure.error === "client_message_id_conflict"
						? "reply_conflict"
						: (failure.error ?? (response.status === 401 ? "delivery_unauthorized" : "delivery_unavailable"));
				throw new CliError(
					failure.message ?? `Message request returned ${response.status}.`,
					code,
					response.status,
					data,
				);
			});
		} finally {
			abort.abort();
			this.options.signal?.removeEventListener("abort", cancel);
			auth.destroy();
		}
	}
}
