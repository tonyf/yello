import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { DELIVERY_INSTRUCTIONS, deliveryContent } from "./envelope";
import { DeliveryFailure } from "./errors";
import type { NativeAdapter, NativeEvent, Pending, Receipt, Recovery } from "./types";

export type ReceiptSelector = { receiverId?: string; revision?: string; connectionGeneration?: string };
type Actions = {
	acknowledge(batchId: string, selector: ReceiptSelector): Promise<unknown>;
	read(batchId: string, selector: ReceiptSelector): Promise<unknown>;
	closed(): void;
};

/** Claude owns this stdio transport and routes notifications to its existing session. */
export class ClaudeAdapter implements NativeAdapter {
	readonly server: Server;
	connectionGeneration?: string;
	assignmentRevision?: string;
	private initialized = false;
	private offered: { id: string; at: number; count: number } | undefined;
	constructor(
		actions: Actions,
		private readonly now = Date.now,
	) {
		this.server = new Server(
			{ name: "yello", version: "0.2.0" },
			{
				capabilities: { experimental: { "claude/channel": {} }, tools: {} },
				instructions: `${DELIVERY_INSTRUCTIONS} Use read_batch to fetch this receiver's pending messages. Call acknowledge_batch with batchId, receiverId, and revision (the event's assignmentRevision) after receiving a batch, even if irrelevant. Readiness probes additionally require connectionGeneration from the event. Repeated batch IDs are redelivery; avoid repeating side effects.`,
			},
		);
		this.server.oninitialized = () => {
			this.initialized = true;
			this.connectionGeneration = crypto.randomUUID();
		};
		this.server.onclose = () => {
			this.initialized = false;
			this.connectionGeneration = undefined;
			actions.closed();
		};
		this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
			tools: [
				{
					name: "read_batch",
					description: "Read the messages in this receiver's pending Yello batch.",
					inputSchema: batchSchema,
					annotations: { readOnlyHint: true },
				},
				{
					name: "acknowledge_batch",
					description:
						"Acknowledge receiving this batch, including when ignored. Does not send a reply or confirm external actions.",
					inputSchema: batchSchema,
					annotations: { destructiveHint: false, idempotentHint: true },
				},
			],
		}));
		this.server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
			try {
				const batchId = params.arguments?.batchId;
				if (typeof batchId !== "string" || batchId.length > 100) throw new Error("A batchId is required");
				const selector = params.arguments as ReceiptSelector;
				const value =
					params.name === "read_batch"
						? await actions.read(batchId, selector)
						: params.name === "acknowledge_batch"
							? await actions.acknowledge(batchId, selector)
							: (() => {
									throw new Error("Unknown Yello tool");
								})();
				return { content: [{ type: "text", text: JSON.stringify(value) }] };
			} catch (error) {
				return {
					isError: true,
					content: [{ type: "text", text: error instanceof Error ? error.message : "Yello tool failed" }],
				};
			}
		});
	}

	async attach(transport: Transport) {
		await this.server.connect(transport);
	}
	async ready() {
		return this.initialized;
	}
	async submit(envelope: NativeEvent): Promise<Receipt> {
		if (!this.initialized)
			throw new DeliveryFailure("Waiting for Claude channel initialization.", "claude_not_initialized", "retry");
		try {
			await this.server.notification({
				method: "notifications/claude/channel",
				params: {
					content: deliveryContent(
						envelope.assignmentRevision || !this.assignmentRevision
							? envelope
							: { ...envelope, assignmentRevision: this.assignmentRevision },
					),
					meta: {
						batch_id: envelope.id,
						receiver_id: envelope.receiverId,
						identity_id: envelope.identityId,
						...(envelope.kind === "probe"
							? { connection_generation: envelope.connectionGeneration }
							: { chat_id: envelope.batch.source.chatId }),
						...(envelope.assignmentRevision ? { assignment_revision: envelope.assignmentRevision } : {}),
					},
				},
			});
			this.offered = {
				id: envelope.id,
				at: this.now(),
				count: this.offered?.id === envelope.id ? this.offered.count + 1 : 1,
			};
			return { harness: "claude" };
		} catch {
			throw new DeliveryFailure(
				"Claude notification receipt is unknown; the same batch will be reoffered after reconnect.",
				"delivery_outcome_unknown",
				"uncertain",
			);
		}
	}

	async reconcile(pending: Pending): Promise<Recovery> {
		if (!this.initialized)
			throw new DeliveryFailure("Waiting for Claude channel initialization.", "claude_not_initialized", "retry");
		if (this.offered?.id === pending.id && this.offered.count >= 3)
			throw new DeliveryFailure(
				"No receipt after three channel notifications. Check that Yello channels are enabled, then reconnect or acknowledge the event.",
				"receipt_overdue",
				"uncertain",
			);
		if (this.offered?.id !== pending.id || this.now() - this.offered.at >= 60_000) await this.submit(pending);
		return { status: "accepted", receipt: { harness: "claude" } };
	}
	async close() {
		this.initialized = false;
		this.connectionGeneration = undefined;
		await this.server.close();
	}
}

const batchSchema = {
	type: "object" as const,
	properties: {
		batchId: { type: "string", description: "batchId from the Yello channel event" },
		receiverId: { type: "string", description: "receiverId from the Yello channel event" },
		revision: { type: "string", description: "assignmentRevision from the Yello channel event" },
		connectionGeneration: {
			type: "string",
			description:
				"Required for readiness probes: copy connectionGeneration from the Yello channel event. Omit for message batches.",
		},
	},
	required: ["batchId", "receiverId", "revision"],
	additionalProperties: false,
};
