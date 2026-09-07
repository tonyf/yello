import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { DELIVERY_INSTRUCTIONS, deliveryContent } from "./envelope";
import { DeliveryFailure } from "./errors";
import type { Envelope, NativeAdapter, Pending, Receipt, Recovery } from "./types";

type Actions = {
	acknowledge(batchId: string): Promise<unknown>;
	read(batchId: string): Promise<unknown>;
	closed(): void;
};

/** Claude owns this stdio transport and routes notifications to its existing session. */
export class ClaudeAdapter implements NativeAdapter {
	readonly server: Server;
	private initialized = false;
	private offered: { id: string; at: number } | undefined;
	constructor(
		actions: Actions,
		private readonly now = Date.now,
	) {
		this.server = new Server(
			{ name: "yello", version: "0.2.0" },
			{
				capabilities: { experimental: { "claude/channel": {} }, tools: {} },
				instructions: `${DELIVERY_INSTRUCTIONS} Use read_batch to fetch this receiver's pending messages. Call acknowledge_batch with the batchId after receiving a batch, even if irrelevant. Repeated batch IDs are redelivery; avoid repeating side effects.`,
			},
		);
		this.server.oninitialized = () => {
			this.initialized = true;
		};
		this.server.onclose = () => {
			this.initialized = false;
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
				const value =
					params.name === "read_batch"
						? await actions.read(batchId)
						: params.name === "acknowledge_batch"
							? await actions.acknowledge(batchId)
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
	async submit(envelope: Envelope): Promise<Receipt> {
		if (!this.initialized)
			throw new DeliveryFailure("Waiting for Claude channel initialization.", "claude_not_initialized", "retry");
		try {
			await this.server.notification({
				method: "notifications/claude/channel",
				params: {
					content: deliveryContent(envelope),
					meta: {
						batch_id: envelope.id,
						receiver_id: envelope.receiverId,
						identity_id: envelope.identityId,
						chat_id: envelope.batch.source.chatId,
					},
				},
			});
			this.offered = { id: envelope.id, at: this.now() };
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
		if (this.offered?.id !== pending.id || this.now() - this.offered.at >= 60_000) await this.submit(pending);
		return { status: "accepted", receipt: { harness: "claude" } };
	}
	async close() {
		this.initialized = false;
		await this.server.close();
	}
}

const batchSchema = {
	type: "object" as const,
	properties: { batchId: { type: "string", description: "batchId from the Yello channel event" } },
	required: ["batchId"],
	additionalProperties: false,
};
