import type { Server, Transport } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CliError } from "@/lib/json-output";
import type { AgentTools } from "@/lib/mcp/tools";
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
		private readonly tools?: AgentTools,
	) {
		// Ordinary CLI imports never load the MCP SDK. Only constructing a channel loads its server.
		this.server = this.createServer(actions);
	}
	private async createServer(actions: ChannelActions) {
		const [{ McpServer }, { createAgentMcpServer }] = await Promise.all([
			import("@modelcontextprotocol/server"),
			import("@/lib/mcp/server"),
		]);

		const mcp = this.tools
			? createAgentMcpServer(this.tools, { claude: true })
			: new McpServer(
					{ name: "yello", version: CLI_VERSION },
					{
						capabilities: { experimental: { "claude/channel": {} }, tools: {} },
						instructions: DELIVERY_INSTRUCTIONS,
					},
				);

		const server = mcp.server;

		server.oninitialized = () => {
			this.initialized = true;

			for (const changed of this.readinessListeners) changed();
		};

		server.onclose = () => {
			this.initialized = false;

			for (const changed of this.readinessListeners) changed();
			actions.closed();
		};

		if (!this.tools) {
			const invoke = async (run: () => ReturnType<ChannelActions["read"]>) => {
				try {
					return { content: [{ type: "text" as const, text: JSON.stringify(await run()) }] };
				} catch (error) {
					const failure =
						error instanceof CliError
							? error
							: new DeliveryFailure("Yello tool failed.", "internal_error", "stop");

					return {
						isError: true,
						content: [
							{ type: "text" as const, text: JSON.stringify({ code: failure.code, message: failure.message }) },
						],
					};
				}
			};

			mcp.registerTool(
				"read_batch",
				{
					description:
						"Read this receiver's pending Yello batch: pass chat for a chat batch, or inbox: true for events.",
					inputSchema: ReadBatchInput,
					annotations: { readOnlyHint: true },
				},
				async (input) => invoke(() => actions.read(input)),
			);
			mcp.registerTool(
				"acknowledge_batch",
				{
					description:
						"Acknowledge receipt even when ignoring a batch: pass chat for a chat batch, or inbox: true for events.",
					inputSchema: AcknowledgeBatchInput,
					annotations: { destructiveHint: false, idempotentHint: true },
				},
				async (input, ctx) => invoke(() => actions.acknowledge(input, ctx.mcpReq.signal)),
			);
		}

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
		this.tools?.close();
		await (await this.server).close();
	}
}
