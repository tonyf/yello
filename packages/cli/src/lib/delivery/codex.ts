import type { z } from "zod";
import {
	type Notify,
	type Result,
	SOURCE_KINDS,
	SUBAGENT_REFUSAL,
	SUBAGENT_SOURCES,
	type Thread,
} from "./codex-protocol";
import { type CodexConnection, CodexRpc, CodexRpcError, CodexTransportError } from "./codex-rpc";
import {
	CODEX_ACTIVE_TURN_MIN_VERSION,
	CODEX_REJECTION_CODES,
	CODEX_TESTED_VERSIONS,
	CODEX_THREAD_LIST_LIMIT,
	READINESS_MAX_AGE_MS,
} from "./constants";
import { DeliveryFailure } from "./errors";
import type { NativeAdapter, NativeCallOptions, NativePresentation, PresentationResult } from "./offer";

type Connect = (
	notify: Notify,
	disconnected: (failure: DeliveryFailure) => void,
	options: NativeCallOptions,
) => Promise<CodexConnection>;

export type TurnStartOutcome =
	| { kind: "success"; turnId: string }
	| { kind: "error"; error: unknown }
	| { kind: "not_written"; failure: DeliveryFailure };

/** Only tested method-specific errors prove the request was rejected. */
export function classifyTurnStart(outcome: TurnStartOutcome): PresentationResult {
	if (outcome.kind === "success") return { kind: "success", turnId: outcome.turnId };

	// A preflight failure proves no turn/start write occurred.
	if (outcome.kind === "not_written") return { kind: "rejected", failure: outcome.failure };
	const { error } = outcome;

	if (error instanceof CodexRpcError) {
		if (error.rpcCode === -32001)
			return { kind: "rejected", failure: new DeliveryFailure(error.message, "-32001", "retry") };

		if (error.rpcCode === -32600 && error.message === SUBAGENT_REFUSAL)
			return { kind: "rejected", failure: new DeliveryFailure(error.message, "delivery_unsupported", "stop") };

		if (CODEX_REJECTION_CODES.some((code) => code === error.rpcCode))
			return { kind: "rejected", failure: new DeliveryFailure(error.message, "codex_rejected", "stop") };
	}

	// No write is also definitive. The same transport error after send is uncertain.
	if (error instanceof CodexTransportError && !error.written) return { kind: "rejected", failure: error };

	return { kind: "uncertain" };
}

function compareVersions(actual: string, required: string) {
	const left = actual.split(".").map(Number);
	const right = required.split(".").map(Number);

	for (let part = 0; part < left.length; part++) {
		const difference = (left[part] ?? 0) - (right[part] ?? 0);

		if (difference !== 0) return difference;
	}

	return 0;
}

function assertCodexDestination(thread: z.infer<typeof Thread>) {
	const { canAcceptDirectInput, parentThreadId, source } = thread;

	const subagent =
		// oxlint-disable-next-line anti-slop/no-runtime-typeof -- Thread already parses this protocol union; its string arm has no discriminator property.
		typeof source === "string"
			? SUBAGENT_SOURCES.some((kind) => kind === source)
			: source !== undefined && "subAgent" in source;

	if (canAcceptDirectInput === false || parentThreadId != null || subagent)
		throw new DeliveryFailure(
			"This Codex thread cannot receive direct native input.",
			"delivery_unsupported",
			"stop",
		);
}

/** The exact loaded destination is valid but is not yet in the unarchived listing. */
export class CodexThreadNotListed extends DeliveryFailure {
	constructor() {
		super("The Codex thread is not listed as unarchived.", "codex_thread_unavailable", "stop");
	}
}

export class CodexAdapter implements NativeAdapter {
	readonly via = "codex";
	private connection: CodexConnection | undefined;
	private connecting: Promise<CodexConnection> | undefined;
	private readonly lifetime = new AbortController();
	private readiness?: { at: number; ready: boolean };
	private readinessRevision = 0;
	private readonly readinessListeners = new Set<() => void>();
	onReadinessChange(changed: () => void) {
		this.readinessListeners.add(changed);

		return () => {
			this.readinessListeners.delete(changed);
		};
	}
	private invalidateReadiness() {
		this.readinessRevision++;
		this.readiness = undefined;

		for (const changed of this.readinessListeners) changed();
	}
	ended: "thread/archived" | "thread/closed" | undefined;
	constructor(
		private readonly threadId: string,
		private readonly connect: Connect,
		private readonly now = Date.now,
		private readonly onEnded: (reason: "thread/archived" | "thread/closed") => void = () => {},
		private readonly onDisconnected: (failure: DeliveryFailure) => void = () => {},
	) {}
	static forSocket(
		threadId: string,
		path: string,
		onEnded?: (reason: "thread/archived" | "thread/closed") => void,
		onDisconnected?: (failure: DeliveryFailure) => void,
	) {
		return new CodexAdapter(
			threadId,
			(notify, disconnected, options) => CodexRpc.connect(path, notify, disconnected, undefined, options),
			Date.now,
			onEnded,
			onDisconnected,
		);
	}
	private notify: Notify = (notification) => {
		if (notification.params.threadId !== this.threadId) return;
		this.invalidateReadiness();

		if (notification.method === "thread/archived" || notification.method === "thread/closed") {
			this.ended = notification.method;
			this.onEnded(notification.method);
		}
	};

	async attach(options: NativeCallOptions = {}): Promise<CodexConnection> {
		// An explicitly closed or terminally failed adapter cannot reconnect.
		if (this.lifetime.signal.aborted || options.signal?.aborted)
			throw new CodexTransportError("Codex adapter closed.", "codex_unavailable", false);

		// Closed threads cannot receive input even while their socket remains open.
		if (this.ended)
			throw new DeliveryFailure("The Codex thread is archived or closed.", "codex_thread_unavailable", "stop");

		// Attachment shares one native lifetime and one in-flight discovery.
		if (this.connecting) return this.connecting;

		if (this.connection) return this.connection;

		this.connecting = this.open({
			...options,
			signal: AbortSignal.any([this.lifetime.signal, ...[options.signal].filter((value) => value !== undefined)]),
		});

		try {
			return await this.connecting;
		} finally {
			this.connecting = undefined;
		}
	}
	private async open(options: NativeCallOptions) {
		let rpc: CodexConnection | undefined;
		rpc = await this.connect(
			this.notify,
			(failure) => {
				if (this.connection !== rpc) return;

				this.connection = undefined;
				this.invalidateReadiness();

				if (failure.disposition !== "retry") this.lifetime.abort(failure);
				this.onDisconnected(failure);
			},
			options,
		);
		this.connection = rpc;

		try {
			const version = rpc.serverVersion;

			const tested =
				version !== undefined &&
				CODEX_TESTED_VERSIONS.some((range) => {
					const [minimum, maximum] = range.split(" ");

					return (
						minimum !== undefined &&
						maximum !== undefined &&
						compareVersions(version, minimum.slice(2)) >= 0 &&
						compareVersions(version, maximum.slice(1)) < 0
					);
				});

			if (!tested)
				throw new DeliveryFailure(
					"This Codex version has not passed the native delivery gate.",
					"codex_untested_version",
					"stop",
				);

			// Spawned subagent threads are readable but never listed, so the destination check reads first.
			const read = await rpc
				.request("thread/read", { threadId: this.threadId, includeTurns: false }, options)
				.catch((cause: unknown) => {
					// Overload is already a retryable failure by the time it leaves the transport.
					if (cause instanceof CodexRpcError)
						throw new DeliveryFailure("The Codex thread cannot be read.", "codex_thread_unavailable", "stop");
					throw cause;
				});

			if (read.thread.id !== this.threadId)
				throw new DeliveryFailure("Codex read a different thread.", "codex_protocol_error", "stop");
			assertCodexDestination(read.thread);

			// Loading fixes the user's sandbox to config defaults, so the worker awaits the client's own load.
			if (read.thread.status.type === "notLoaded")
				throw new DeliveryFailure("The Codex thread is not loaded.", "codex_thread_unavailable", "retry");

			let found = false;
			let cursor: string | null = null;

			for (let page = 0; page < CODEX_THREAD_LIST_LIMIT; page++) {
				const result: Result<"thread/list"> = await rpc.request(
					"thread/list",
					{
						archived: false,
						sourceKinds: [...SOURCE_KINDS],
						limit: CODEX_THREAD_LIST_LIMIT,
						cursor,
					},
					options,
				);

				const thread = result.data.find((candidate) => candidate.id === this.threadId);

				if (thread) {
					assertCodexDestination(thread);
					found = true;
					break;
				}

				if (result.nextCursor === null) break;
				cursor = result.nextCursor;
			}

			if (!found) throw new CodexThreadNotListed();

			return rpc;
		} catch (error) {
			// A rejected discovery must never leave a closed connection reusable by attach().
			this.connection = undefined;
			rpc.close();
			throw error;
		}
	}
	async ready(maxAgeMs = READINESS_MAX_AGE_MS, options: NativeCallOptions = {}) {
		const rpc = await this.attach(options);

		if (this.readiness && this.now() - this.readiness.at < maxAgeMs) return this.readiness.ready;
		const revision = this.readinessRevision;
		const { thread } = await rpc.request("thread/read", { threadId: this.threadId, includeTurns: false }, options);

		if (thread.id !== this.threadId)
			throw new DeliveryFailure("Codex read a different thread.", "codex_protocol_error", "stop");
		assertCodexDestination(thread);

		const ready =
			thread.status.type === "idle" ||
			(thread.status.type === "active" &&
				rpc.serverVersion !== undefined &&
				compareVersions(rpc.serverVersion, CODEX_ACTIVE_TURN_MIN_VERSION) >= 0 &&
				!thread.status.activeFlags?.includes("waitingOnApproval"));

		if (revision === this.readinessRevision) this.readiness = { at: this.now(), ready };

		return ready;
	}
	async submit(presentation: NativePresentation, options: NativeCallOptions = {}): Promise<PresentationResult> {
		const { content } = presentation;
		let rpc: CodexConnection;

		try {
			// Readiness is refreshed after reservation because approval state can change between ticks.
			if (!(await this.ready(0, options)))
				return classifyTurnStart({
					kind: "not_written",
					failure: new DeliveryFailure("Codex is not ready for input.", "codex_unavailable", "retry"),
				});
			rpc = await this.attach(options);
		} catch (error) {
			// A readiness failure occurs before turn/start and cannot have presented the reserved content.
			return classifyTurnStart({
				kind: "not_written",
				failure:
					error instanceof DeliveryFailure
						? error
						: new DeliveryFailure("Codex readiness failed.", "internal_error", "stop"),
			});
		}

		await options.beforeWrite?.();
		options.signal?.throwIfAborted();

		try {
			const { turn } = await rpc.request(
				"turn/start",
				{
					threadId: this.threadId,
					input: [],
					toolOutput: { name: "yello_events", namespace: "yello", output: content },
				},
				options,
			);

			return classifyTurnStart({ kind: "success", turnId: turn.id });
		} catch (error) {
			return classifyTurnStart({ kind: "error", error });
		}
	}
	async close() {
		this.lifetime.abort();
		this.connection?.close();
		this.connection = undefined;
		this.readiness = undefined;
	}
}
