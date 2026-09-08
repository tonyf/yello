import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { CLI_VERSION } from "@/lib/version";
import { DELIVERY_INSTRUCTIONS, deliveryContent } from "./envelope";
import { DeliveryFailure, transportFailure } from "./errors";
import type { NativeAdapter, NativeEvent, Offer } from "./types";

export type ReceiptSelector = { receiverId?: string; revision?: string; connectionGeneration?: string };
export type ChannelActions = {
	read(batchId: string, selector: ReceiptSelector): Promise<unknown>;
	acknowledge(batchId: string, selector: ReceiptSelector): Promise<unknown>;
	closed(): void;
};

const batchSchema = {
	type: "object" as const,
	properties: {
		batchId: { type: "string", description: "batchId from the Yello channel event" },
		receiverId: { type: "string", description: "receiverId from the Yello channel event" },
		revision: { type: "string", description: "assignmentRevision from the Yello channel event" },
		connectionGeneration: {
			type: "string",
			description: "Required for readiness probes: connectionGeneration from the event. Omit for message batches.",
		},
	},
	required: ["batchId", "receiverId", "revision"],
	additionalProperties: false,
};

/**
 * Claude Code channel (research preview): a stdio MCP server that pushes `notifications/claude/channel`.
 * Claude never acknowledges notifications, so receipts come only from the tools below or the CLI.
 */
export class ClaudeAdapter implements NativeAdapter {
	readonly server: Server;
	connectionGeneration?: string;
	private initialized = false;
	constructor(
		actions: ChannelActions,
		private readonly now = Date.now,
	) {
		this.server = new Server(
			{ name: "yello", version: CLI_VERSION },
			{
				capabilities: { experimental: { "claude/channel": {} }, tools: {} },
				instructions: `${DELIVERY_INSTRUCTIONS} Use read_batch to fetch this receiver's pending messages and acknowledge_batch (batchId, receiverId, revision from the event; connectionGeneration for probes) after receiving a batch, even if irrelevant.`,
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
				let value: unknown;
				switch (params.name) {
					case "read_batch":
						value = await actions.read(batchId, selector);
						break;
					case "acknowledge_batch":
						value = await actions.acknowledge(batchId, selector);
						break;
					default:
						throw new Error("Unknown Yello tool");
				}
				return { content: [{ type: "text", text: JSON.stringify(value) }] };
			} catch (error) {
				return {
					isError: true,
					content: [{ type: "text", text: error instanceof Error ? error.message : "Yello tool failed" }],
				};
			}
		});
	}

	attach(transport: Transport) {
		return this.server.connect(transport);
	}
	async ready() {
		return this.initialized;
	}
	async submit(event: NativeEvent): Promise<Offer> {
		if (!this.initialized)
			throw new DeliveryFailure("Waiting for Claude channel initialization.", "claude_not_initialized", "retry");
		try {
			await this.server.notification({
				method: "notifications/claude/channel",
				params: {
					content: deliveryContent(event),
					meta: {
						batch_id: event.id,
						receiver_id: event.receiverId,
						assignment_revision: event.assignmentRevision,
						...(event.kind === "probe"
							? { connection_generation: event.connectionGeneration }
							: { chat_id: event.batch.source.chatId }),
					},
				},
			});
		} catch (error) {
			throw transportFailure(
				`Claude channel write failed: ${error instanceof Error ? error.message : error}`,
				"claude_channel_closed",
			);
		}
		return { via: "claude", at: this.now() };
	}
	failed() {
		return false;
	}
	async close() {
		this.initialized = false;
		this.connectionGeneration = undefined;
		await this.server.close();
	}
}
