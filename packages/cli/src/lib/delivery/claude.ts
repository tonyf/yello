import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { z } from "zod";
import { CliError } from "@/lib/json-output";
import { CLI_VERSION } from "@/lib/version";
import type { DeliveryCoordinator } from "./coordinator";
import { DELIVERY_INSTRUCTIONS } from "./envelope";
import { DeliveryFailure } from "./errors";
import type { InboxLane } from "./inbox-lane";
import type { NativeAdapter, NativeCallOptions, NativePresentation, PresentationResult } from "./offer";
import { AcknowledgeBatchInput, ReadBatchInput } from "./schemas";
import type { DeliveryStream } from "./stream";

type BatchResult = Awaited<ReturnType<DeliveryCoordinator["read" | "ack"] | InboxLane["read" | "ack"]>>;

export type ChannelActions = {
	read(input: z.infer<typeof ReadBatchInput>): Promise<BatchResult>;
	acknowledge(input: z.infer<typeof AcknowledgeBatchInput>, signal?: AbortSignal): Promise<BatchResult>;
	closed(): void;
};

export class ClaudeAdapter implements NativeAdapter {
	readonly via = "claude";
	readonly server: Promise<Server>;
	private initialized = false;
	private readonly readinessListeners = new Set<() => void>();
	onReadinessChange(changed: () => void) {
		this.readinessListeners.add(changed);
		const unwatchStream = this.stream?.onAttachmentChange(changed);

		return () => {
			this.readinessListeners.delete(changed);
			unwatchStream?.();
		};
	}
	/** While channels stay a research preview, an attached Monitor stream is the presentation path and the channel the fallback. */
	constructor(
		actions: ChannelActions,
		private readonly stream?: DeliveryStream,
	) {
		// Ordinary CLI imports never load the MCP SDK. Only constructing a channel loads its server.
		this.server = this.createServer(actions);
	}
	private async createServer(actions: ChannelActions) {
		const [{ Server }, { CallToolRequestSchema, ListToolsRequestSchema }] = await Promise.all([
			import("@modelcontextprotocol/sdk/server/index.js"),
			import("@modelcontextprotocol/sdk/types.js"),
		]);

		const server = new Server(
			{ name: "yello", version: CLI_VERSION },
			{ capabilities: { experimental: { "claude/channel": {} }, tools: {} }, instructions: DELIVERY_INSTRUCTIONS },
		);

		server.oninitialized = () => {
			this.initialized = true;

			for (const changed of this.readinessListeners) changed();
		};

		server.onclose = () => {
			this.initialized = false;

			for (const changed of this.readinessListeners) changed();
			actions.closed();
		};

		server.setRequestHandler(ListToolsRequestSchema, async () => ({
			tools: [
				{
					name: "read_batch",
					description:
						"Read this receiver's pending Yello batch: pass chat for a chat batch, or inbox: true for events.",
					inputSchema: { ...z.toJSONSchema(ReadBatchInput), type: "object" as const },
					annotations: { readOnlyHint: true },
				},
				{
					name: "acknowledge_batch",
					description:
						"Acknowledge receipt even when ignoring a batch: pass chat for a chat batch, or inbox: true for events.",
					inputSchema: { ...z.toJSONSchema(AcknowledgeBatchInput), type: "object" as const },
					annotations: { destructiveHint: false, idempotentHint: true },
				},
			],
		}));
		server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: input } }, { signal }) => {
			try {
				let data: unknown;

				if (name === "read_batch") data = await actions.read(ReadBatchInput.parse(input));
				else if (name === "acknowledge_batch")
					data = await actions.acknowledge(AcknowledgeBatchInput.parse(input), signal);
				else throw new DeliveryFailure("Unknown Yello tool.", "invalid_selector", "stop");

				return { content: [{ type: "text", text: JSON.stringify(data) }] };
			} catch (error) {
				const failure =
					error instanceof CliError
						? error
						: new DeliveryFailure(
								error instanceof z.ZodError ? "Invalid batch selector." : "Yello tool failed.",
								error instanceof z.ZodError ? "invalid_selector" : "internal_error",
								"stop",
							);

				return {
					isError: true,
					content: [{ type: "text", text: JSON.stringify({ code: failure.code, message: failure.message }) }],
				};
			}
		});

		return server;
	}
	async attach(transport: Transport) {
		await (await this.server).connect(transport);
	}
	async ready() {
		return this.stream?.attached === true || this.initialized;
	}
	async submit(presentation: NativePresentation, options: NativeCallOptions = {}): Promise<PresentationResult> {
		if (this.stream?.attached) return this.stream.submit(presentation, options);
		const server = await this.server;

		if (
			!this.initialized ||
			options.signal?.aborted ||
			(options.deadline !== undefined && options.deadline <= performance.now())
		)
			return {
				kind: "rejected",
				failure: new DeliveryFailure(
					"Claude channel is not initialized or has closed.",
					"delivery_disconnected",
					"retry",
				),
			};
		await options.beforeWrite?.();
		options.signal?.throwIfAborted();
		const { content } = presentation;

		const meta: Record<string, string> =
			presentation.kind === "notice"
				? {
						notice_id: presentation.noticeId,
						context_key: presentation.contextKey,
					}
				: {
						batch_id: presentation.batchId,
						receiver_id: presentation.receiverId,
						...(presentation.kind === "probe"
							? { connection_generation: presentation.connectionGeneration }
							: presentation.kind === "event"
								? { inbox: "true" }
								: { chat_id: presentation.chatId }),
					};

		if (presentation.kind === "notice" && presentation.chatId) meta.chat_id = presentation.chatId;

		let timer: ReturnType<typeof setTimeout> | undefined;
		let cancel: () => void = () => {};

		try {
			const interrupted = new Promise<never>((_, reject) => {
				cancel = () =>
					reject(new DeliveryFailure("Claude notification interrupted.", "delivery_disconnected", "uncertain"));
				options.signal?.addEventListener("abort", cancel, { once: true });

				if (options.deadline !== undefined)
					timer = setTimeout(cancel, Math.max(0, options.deadline - performance.now()));
			});

			await Promise.race([
				interrupted,
				server.notification({
					method: "notifications/claude/channel",
					params: {
						content,
						meta,
					},
				}),
			]);

			return { kind: "success" };
		} catch {
			// Once notification writing starts, a transport failure cannot prove non-delivery.
			return { kind: "uncertain" };
		} finally {
			clearTimeout(timer);
			options.signal?.removeEventListener("abort", cancel);
		}
	}
	async close() {
		this.initialized = false;
		await (await this.server).close();
	}
}
