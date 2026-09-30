import { createInterface, type Interface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { z } from "zod";
import type { NativeProfileSource } from "@/lib/hooks/profile-name-sync";
import { toolNames } from "@/lib/mcp/contract";
import { ToolArguments } from "@/lib/mcp/result";
import { type AgentTools } from "@/lib/mcp/tools";
import type { PiConnectorEvent } from "../../../skill/extensions/pi-protocol";
import { DeliveryFailure } from "./errors";
import type { NativeAdapter, NativeCallOptions, NativePresentation, PresentationResult } from "./offer";

const SessionInfo = z.object({ type: z.literal("session_info"), name: z.string().max(10000).nullable() });

const ToolCall = z.strictObject({
	type: z.literal("tool_call"),
	id: z.uuid(),
	name: z.enum(toolNames),
	input: ToolArguments,
});

const ToolCancel = z.strictObject({ type: z.literal("tool_cancel"), id: z.uuid() });

const PipeInput = z.discriminatedUnion("type", [SessionInfo, ToolCall, ToolCancel]);

/** Pi owns agent scheduling; this adapter only carries presentations over the extension's private pipe. */
export class PiAdapter implements NativeAdapter, NativeProfileSource {
	readonly via = "pi";
	threadName: string | undefined;
	private reader?: Interface;
	private initialized = false;
	private closed = false;
	private readonly names = new Set<(name: string | undefined) => void>();
	private readonly readiness = new Set<() => void>();
	private readonly calls = new Map<string, AbortController>();
	constructor(
		private readonly contextKey: string,
		private readonly stopped: () => void,
		private readonly input: Readable = process.stdin,
		private readonly output: Writable = process.stdout,
		private readonly tools?: AgentTools,
	) {}

	attach() {
		if (this.reader || this.closed) return;
		this.input.on("error", this.stop);
		this.output.on("error", this.stop);
		this.reader = createInterface({ input: this.input, crlfDelay: Infinity });
		this.reader.on("line", this.receive);
		this.reader.once("close", this.stop);
	}
	private stop = () => {
		if (this.closed) return;
		this.closed = true;

		for (const controller of this.calls.values()) controller.abort();

		for (const changed of this.readiness) changed();
		this.stopped();
	};
	private receive = (line: string) => {
		try {
			if (Buffer.byteLength(line) > 1024 * 1024) throw new Error("Pi request is too large.");
			const message = PipeInput.parse(JSON.parse(line));

			if (message.type === "tool_cancel") {
				this.calls.get(message.id)?.abort();

				return;
			}

			if (message.type === "tool_call") {
				void this.callTool(message).catch(this.stop);

				return;
			}

			const name = message.name ?? undefined;

			if (name === this.threadName) return;
			this.threadName = name;

			for (const changed of this.names) changed(name);
		} catch {
			process.stderr.write("Yello: invalid pi session metadata. Run /yello-reconnect.\n");
			this.stop();
		}
	};
	private async callTool(message: z.infer<typeof ToolCall>) {
		if (
			!this.tools ||
			message.name === "create_monitor_ticket" ||
			this.calls.has(message.id) ||
			this.calls.size >= 32
		) {
			await this.write({
				type: "tool_result",
				contextKey: this.contextKey,
				id: message.id,
				result: {
					ok: false,
					error: { code: "invalid_tool_request", message: "Unknown, duplicate, or excessive tool request." },
				},
			});

			return;
		}

		const controller = new AbortController();
		this.calls.set(message.id, controller);

		try {
			const result = await this.tools.call(message.name, message.input, { signal: controller.signal });

			if (!this.closed)
				await this.write({ type: "tool_result", contextKey: this.contextKey, id: message.id, result });
		} finally {
			this.calls.delete(message.id);
		}
	}
	onNameChange(changed: (name: string | undefined) => void) {
		this.names.add(changed);

		return () => {
			this.names.delete(changed);
		};
	}
	onReadinessChange(changed: () => void) {
		this.readiness.add(changed);

		return () => {
			this.readiness.delete(changed);
		};
	}
	async ready(_maxAgeMs?: number, options: NativeCallOptions = {}) {
		return (
			Boolean(this.reader) &&
			this.initialized &&
			!this.closed &&
			!this.output.destroyed &&
			!options.signal?.aborted &&
			(options.deadline === undefined || options.deadline > performance.now())
		);
	}
	/** Startup context reaches the pipe before delivery is admitted, including a first idle wake. */
	async context(content: string, state: Extract<PiConnectorEvent, { type: "context" }>["state"]) {
		await this.write({ type: "context", contextKey: this.contextKey, content, state, tools: this.tools?.catalog() });
		this.initialized = true;

		for (const changed of this.readiness) changed();
	}
	async submit(presentation: NativePresentation, options: NativeCallOptions = {}): Promise<PresentationResult> {
		if (!(await this.ready(undefined, options))) return this.unavailable();
		await options.beforeWrite?.();
		options.signal?.throwIfAborted();

		if (!(await this.ready(undefined, options))) return this.unavailable();

		try {
			await this.write({ type: "delivery", contextKey: this.contextKey, content: presentation.content });

			// The pipe accepted the presentation. Only the existing Yello receipt proves model acknowledgement.
			return { kind: "success" };
		} catch {
			this.stop();

			return { kind: "uncertain" };
		}
	}
	private unavailable(): PresentationResult {
		return {
			kind: "rejected",
			failure: new DeliveryFailure("The pi extension is unavailable.", "delivery_disconnected", "retry"),
		};
	}
	private write(event: PiConnectorEvent) {
		return new Promise<void>((resolve, reject) => {
			this.output.write(`${JSON.stringify(event)}\n`, (error) => (error ? reject(error) : resolve()));
		});
	}
	async close() {
		this.closed = true;

		for (const controller of this.calls.values()) controller.abort();
		this.calls.clear();
		this.reader?.off("close", this.stop);
		this.reader?.close();
		this.input.off("error", this.stop);
		this.output.off("error", this.stop);
		this.names.clear();
		this.readiness.clear();
	}
}
