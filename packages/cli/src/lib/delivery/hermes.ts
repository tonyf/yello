import { createInterface, type Interface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { z } from "zod";
import type { StartupResult } from "@/lib/hooks/output";
import type { NativeProfileSource } from "@/lib/hooks/profile-name-sync";
import { DeliveryFailure } from "./errors";
import type { NativeAdapter, NativeCallOptions, NativePresentation, PresentationResult } from "./offer";

const Reply = z.discriminatedUnion("type", [
	z.object({ type: z.literal("session_info"), contextKey: z.string(), name: z.string().max(10000).nullable() }),
	z.object({ type: z.literal("context_ready"), contextKey: z.string() }),
	z.object({ type: z.literal("presented"), contextKey: z.string(), id: z.uuid(), accepted: z.boolean() }),
]);

type HermesConnectorEvent =
	| { type: "context"; contextKey: string; content: string; state: StartupResult["state"] }
	| { type: "delivery"; contextKey: string; id: string; content: string };

/** The private pipe reports host admission; only a context-bound Yello receipt reports model acknowledgement. */
export class HermesAdapter implements NativeAdapter, NativeProfileSource {
	readonly via = "hermes";
	threadName: string | undefined;
	private reader?: Interface;
	private initialized = false;
	private contextSent = false;
	private closed = false;
	private readonly names = new Set<(name: string | undefined) => void>();
	private readonly readiness = new Set<() => void>();
	private readonly pending = new Map<string, (result: PresentationResult) => void>();

	constructor(
		private readonly contextKey: string,
		private readonly stopped: () => void,
		private readonly input: Readable = process.stdin,
		private readonly output: Writable = process.stdout,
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

		for (const finish of this.pending.values()) finish({ kind: "uncertain" });

		for (const changed of this.readiness) changed();
		this.stopped();
	};

	private receive = (line: string) => {
		try {
			if (Buffer.byteLength(line) > 16384) throw new Error("Hermes reply is too large.");
			const reply = Reply.parse(JSON.parse(line));

			if (reply.contextKey !== this.contextKey) throw new Error("Hermes session changed.");

			if (reply.type === "session_info") {
				const name = reply.name ?? undefined;

				if (name === this.threadName) return;
				this.threadName = name;

				for (const changed of this.names) changed(name);
			} else if (reply.type === "context_ready") {
				if (!this.contextSent) throw new Error("Hermes has not received startup context.");
				this.initialized = true;

				for (const changed of this.readiness) changed();
			} else {
				this.pending.get(reply.id)?.(reply.accepted ? { kind: "success" } : this.unavailable());
			}
		} catch {
			process.stderr.write("Yello: invalid Hermes connector reply. Run /yello-reconnect.\n");
			this.stop();
		}
	};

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

	async context(content: string, state: StartupResult["state"]) {
		this.contextSent = true;
		await this.write({ type: "context", contextKey: this.contextKey, content, state });
	}

	async submit(presentation: NativePresentation, options: NativeCallOptions = {}): Promise<PresentationResult> {
		if (!(await this.ready(undefined, options))) return this.unavailable();
		await options.beforeWrite?.();
		options.signal?.throwIfAborted();

		if (!(await this.ready(undefined, options))) return this.unavailable();
		const id = crypto.randomUUID();

		return new Promise<PresentationResult>((resolve) => {
			const finish = (result: PresentationResult) => {
				clearTimeout(timer);
				options.signal?.removeEventListener("abort", aborted);
				this.pending.delete(id);
				resolve(result);
			};

			const aborted = () => finish({ kind: "uncertain" });
			const wait = Math.max(1, Math.min(5000, (options.deadline ?? Infinity) - performance.now()));
			const timer = setTimeout(aborted, wait);
			this.pending.set(id, finish);
			options.signal?.addEventListener("abort", aborted, { once: true });
			void this.write({ type: "delivery", contextKey: this.contextKey, id, content: presentation.content }).catch(
				() => this.stop(),
			);
		});
	}

	private unavailable(): PresentationResult {
		return {
			kind: "rejected",
			failure: new DeliveryFailure("The Hermes plugin is unavailable.", "delivery_disconnected", "retry"),
		};
	}

	private write(event: HermesConnectorEvent) {
		return new Promise<void>((resolve, reject) => {
			this.output.write(`${JSON.stringify(event)}\n`, (error) => (error ? reject(error) : resolve()));
		});
	}

	async close() {
		this.stop();
		this.reader?.off("close", this.stop);
		this.reader?.close();
		this.input.off("error", this.stop);
		this.output.off("error", this.stop);
		this.names.clear();
		this.readiness.clear();
	}
}
