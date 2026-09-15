import { z } from "zod";
import { assertCodexDestination } from "./codex";
import {
	DESKTOP_STREAM_VERSION,
	DesktopChange,
	DesktopClientStatus,
	DesktopOwner,
	DesktopStarted,
	DesktopState,
	DesktopSteered,
	DesktopTask,
	type DesktopBroadcast,
} from "./codex-desktop-protocol";
import { CodexDesktopRpc, DesktopRequestError } from "./codex-desktop-rpc";
import { CodexTransportError } from "./codex-rpc";
import { CODEX_RPC_TIMEOUT_MS, READINESS_MAX_AGE_MS } from "./constants";
import { DeliveryFailure } from "./errors";
import type { NativeAdapter, NativeCallOptions, NativePresentation, PresentationResult } from "./offer";

type Connect = (
	notify: (message: DesktopBroadcast) => void,
	disconnected: (error: CodexTransportError) => void,
	options: NativeCallOptions,
) => Promise<CodexDesktopRpc>;

const STATE_FIELDS = new Set(Object.keys(DesktopState.shape));

// These errors originate before the router/recipient calls the turn handler.
const ROUTER_REJECTIONS = new Set(["no-client-found", "request-version-mismatch", "no-handler-for-request"]);

/** A follower of the desktop's existing owner; never loads or takes ownership of a task. */
export class CodexDesktopAdapter implements NativeAdapter {
	readonly via = "codex";
	private readonly lifetime = new AbortController();
	private readonly listeners = new Set<() => void>();
	private readonly snapshotListeners = new Set<(error?: Error) => void>();
	private rpc?: CodexDesktopRpc;
	private connecting?: Promise<CodexDesktopRpc>;
	private refreshing?: Promise<void>;
	private owner?: string;
	private state?: z.infer<typeof DesktopState>;
	private stateAt = 0;
	private revision = -1;
	private dirty = true;
	private ended = false;
	private name: string | undefined;
	private readonly nameListeners = new Set<(name: string | undefined) => void>();

	constructor(
		private readonly threadId: string,
		private readonly connect: Connect,
		private readonly onEnded: () => void = () => {},
		private readonly onDisconnected: (failure: DeliveryFailure) => void = () => {},
		private readonly now = Date.now,
	) {}
	static forSocket(
		threadId: string,
		path: string,
		onEnded?: () => void,
		onDisconnected?: (failure: DeliveryFailure) => void,
	) {
		return new CodexDesktopAdapter(
			threadId,
			(notify, disconnected, options) => CodexDesktopRpc.connect(path, notify, disconnected, options),
			onEnded,
			onDisconnected,
		);
	}
	get threadName() {
		return this.name;
	}
	onNameChange(changed: (name: string | undefined) => void) {
		this.nameListeners.add(changed);

		return () => {
			this.nameListeners.delete(changed);
		};
	}
	private updateName(name: string | null | undefined) {
		const next = name?.trim() || undefined;

		if (next === this.name) return;
		this.name = next;

		for (const changed of this.nameListeners) changed(next);
	}
	onReadinessChange(changed: () => void) {
		this.listeners.add(changed);

		return () => {
			this.listeners.delete(changed);
		};
	}
	private changed() {
		for (const listener of this.listeners) listener();
	}
	async attach(options: NativeCallOptions = {}): Promise<CodexDesktopRpc> {
		this.assertLive(options);

		if (this.connecting) return this.connecting;

		if (this.rpc) return this.rpc;
		this.connecting = this.open(options);

		try {
			return await this.connecting;
		} finally {
			this.connecting = undefined;
		}
	}
	private async open(options: NativeCallOptions) {
		const signal = AbortSignal.any([
			this.lifetime.signal,
			...[options.signal].filter((value) => value !== undefined),
		]);

		const rpc = await this.connect(this.notify, this.disconnected, { ...options, signal });
		this.rpc = rpc;

		try {
			const response = await rpc.request(
				"thread-owner-discovery",
				{ conversationId: this.threadId, hostId: "local" },
				undefined,
				{ ...options, signal },
			);

			if (!response.handledByClientId || !DesktopOwner.safeParse(response.result).success)
				throw new DeliveryFailure(
					"Desktop owner does not support native input.",
					"codex_unsupported_version",
					"stop",
				);
			this.owner = response.handledByClientId;
			await this.refresh({ ...options, signal });
			const state = this.destination();

			if (state.threadRuntimeStatus.type === "notLoaded")
				throw new DeliveryFailure("The desktop task is not loaded.", "codex_thread_unavailable", "retry");

			return rpc;
		} catch (cause) {
			this.reset();
			throw cause instanceof DesktopRequestError
				? new DeliveryFailure("No desktop window owns this task.", "codex_unavailable", "retry")
				: cause;
		}
	}
	private assertLive(options: NativeCallOptions) {
		if (this.ended) throw new DeliveryFailure("The desktop task is archived.", "codex_thread_unavailable", "stop");

		if (this.lifetime.signal.aborted || options.signal?.aborted)
			throw new CodexTransportError("Desktop adapter closed.", "codex_unavailable", false);
	}
	private destination() {
		if (!this.state || this.dirty)
			throw new DeliveryFailure("Desktop task state is not current.", "codex_unavailable", "retry");

		if (this.state.id !== this.threadId || this.state.hostId !== "local")
			throw new DeliveryFailure("Desktop returned a different task.", "codex_protocol_error", "stop");

		for (const source of [this.state.source, this.state.threadSource]) {
			assertCodexDestination({ ...this.state, status: this.state.threadRuntimeStatus, source });
		}

		return this.state;
	}
	private refresh(options: NativeCallOptions): Promise<void> {
		if (this.refreshing) return this.refreshing;
		const refreshing = this.requestSnapshot(options);
		this.refreshing = refreshing;

		return refreshing.finally(() => {
			if (this.refreshing === refreshing) this.refreshing = undefined;
		});
	}
	private requestSnapshot(options: NativeCallOptions) {
		return new Promise<void>((resolve, reject) => {
			const signal = AbortSignal.any([
				this.lifetime.signal,
				...[options.signal].filter((value) => value !== undefined),
			]);

			const done = (error?: Error) => {
				clearTimeout(timer);
				signal.removeEventListener("abort", aborted);
				this.snapshotListeners.delete(snapshot);

				if (error) reject(error);
				else resolve();
			};

			const aborted = () =>
				done(new CodexTransportError("Desktop snapshot unavailable.", "codex_unavailable", false));

			const snapshot = (error?: Error) => {
				if (error) done(error);
				else if (this.rpc && !this.dirty) done();
				else aborted();
			};

			const timer = setTimeout(
				aborted,
				Math.max(0, Math.min(CODEX_RPC_TIMEOUT_MS, (options.deadline ?? Infinity) - performance.now())),
			);

			signal.addEventListener("abort", aborted, { once: true });
			this.snapshotListeners.add(snapshot);

			if (signal.aborted || !this.rpc || !this.owner) {
				aborted();

				return;
			}

			try {
				this.rpc.follow(this.threadId, this.owner, true);
			} catch {
				aborted();
			}
		});
	}
	private notify = (message: DesktopBroadcast) => {
		try {
			this.receive(message);
		} catch (cause) {
			const failure =
				cause instanceof DeliveryFailure
					? cause
					: new DeliveryFailure("Unsupported desktop task state.", "codex_protocol_error", "stop");

			this.reset(failure);
			this.lifetime.abort(failure);
			this.onDisconnected(failure);
		}
	};
	private receive(message: DesktopBroadcast) {
		if (message.method === "client-status-changed") {
			const status = DesktopClientStatus.parse(message.params);

			if (status.clientId === this.owner && status.status === "disconnected")
				this.disconnected(new CodexTransportError("Desktop task owner disconnected.", "codex_unavailable", false));

			return;
		}

		if (message.sourceClientId !== this.owner) return;

		if (message.method === "thread-archived") {
			const task = DesktopTask.parse(message.params);

			if (task.hostId === "local" && task.conversationId === this.threadId) {
				this.ended = true;
				this.reset(new DeliveryFailure("The desktop task is archived.", "codex_thread_unavailable", "stop"));
				this.onEnded();
			}

			return;
		}

		if (message.method !== "thread-stream-state-changed") return;
		const task = DesktopTask.parse(message.params);

		if (task.hostId !== "local" || task.conversationId !== this.threadId) return;

		if (message.version !== DESKTOP_STREAM_VERSION)
			throw new DeliveryFailure("Unsupported desktop stream version.", "codex_unsupported_version", "stop");
		this.streamChange(DesktopChange.parse(message.params).change);
	}
	private streamChange(change: z.infer<typeof DesktopChange>["change"]) {
		if (change.type === "snapshot") {
			// A delayed snapshot must never overwrite newer patches from the same owner.
			if (change.revision < this.revision) return;
			const previouslyReady = this.state && desktopReady(this.state);
			this.state = change.conversationState;
			this.revision = change.revision;
			this.stateAt = this.now();
			this.dirty = false;
			this.destination();
			this.updateName(this.state.title);

			for (const listener of this.snapshotListeners) listener();

			if (previouslyReady !== undefined && previouslyReady !== desktopReady(this.state)) this.changed();

			return;
		}

		if (change.revision <= this.revision) return;

		const affectsReadiness = change.patches.some(
			({ path }) =>
				path.length === 0 || (STATE_FIELDS.has(String(path[0])) && !(path.length === 1 && path[0] === "title")),
		);

		if (change.baseRevision !== this.revision || affectsReadiness) {
			this.dirty = true;
			// Stop pending name writes until a snapshot revalidates the destination and title.
			this.updateName(undefined);
			this.changed();
		}

		this.revision = change.revision;

		if (!this.dirty && this.state) this.applyNamePatches(change.patches);
	}
	private applyNamePatches(patches: Extract<z.infer<typeof DesktopChange>["change"], { type: "patches" }>["patches"]) {
		let title = this.state?.title;

		for (const patch of patches) {
			if (patch.path.length !== 1 || patch.path[0] !== "title") continue;
			title = patch.op === "remove" ? undefined : DesktopState.shape.title.unwrap().parse(patch.value);
		}

		if (this.state) this.state.title = title;
		this.updateName(title);
	}
	async ready(maxAgeMs = READINESS_MAX_AGE_MS, options: NativeCallOptions = {}) {
		await this.attach(options);

		if (this.dirty || this.now() - this.stateAt >= maxAgeMs) await this.refresh(options);
		this.assertLive(options);

		return desktopReady(this.destination());
	}
	async submit(presentation: NativePresentation, options: NativeCallOptions = {}): Promise<PresentationResult> {
		try {
			if (!(await this.ready(0, options))) return notReady();
		} catch (cause) {
			return {
				kind: "rejected",
				failure:
					cause instanceof DeliveryFailure
						? cause
						: new DeliveryFailure("Desktop readiness failed.", "codex_unavailable", "retry"),
			};
		}

		await options.beforeWrite?.();
		options.signal?.throwIfAborted();

		if (!this.rpc || !this.owner || this.dirty || this.ended || !this.state || !desktopReady(this.state))
			return notReady();

		return this.deliver(presentation.content, this.state, this.rpc, this.owner, options);
	}
	private async deliver(
		content: string,
		state: z.infer<typeof DesktopState>,
		rpc: CodexDesktopRpc,
		owner: string,
		options: NativeCallOptions,
	): Promise<PresentationResult> {
		const toolOutput = { name: "yello_events", namespace: "yello", output: content };

		try {
			if (state.threadRuntimeStatus.type === "active") {
				const response = await rpc.request(
					"thread-follower-steer-turn",
					{
						conversationId: this.threadId,
						input: [],
						toolOutput,
						attachments: [],
						restoreMessage: {
							id: crypto.randomUUID(),
							text: content,
							cwd: state.cwd,
							createdAt: this.now(),
							context: {
								prompt: content,
								addedFiles: [],
								fileAttachments: [],
								ideContext: null,
								imageAttachments: [],
								workspaceRoots: state.cwd ? [state.cwd] : [],
							},
						},
					},
					owner,
					options,
				);

				return { kind: "success", turnId: DesktopSteered.parse(response.result).result.turnId };
			}

			const response = await rpc.request(
				"thread-follower-start-turn",
				{
					conversationId: this.threadId,
					turnStart: {
						request: { threadId: this.threadId, input: [], toolOutput },
						context: { writingBlockContextPrepared: true },
					},
				},
				owner,
				options,
			);

			return { kind: "success", turnId: DesktopStarted.parse(response.result).result.turn.id };
		} catch (cause) {
			if (
				(cause instanceof DesktopRequestError && ROUTER_REJECTIONS.has(cause.message)) ||
				(cause instanceof CodexTransportError && !cause.written)
			)
				return notReady();

			// Desktop discards app-server error codes. A handler error or timeout may follow acceptance.
			return { kind: "uncertain" };
		}
	}
	private disconnected = (failure: CodexTransportError) => {
		this.reset(failure);

		if (failure.disposition !== "retry") this.lifetime.abort(failure);
		this.changed();
		this.onDisconnected(failure);
	};
	private reset(error?: Error) {
		this.rpc?.close();
		this.rpc = undefined;
		this.owner = undefined;
		this.state = undefined;
		this.revision = -1;
		this.dirty = true;
		this.updateName(undefined);

		for (const listener of this.snapshotListeners) listener(error);
	}
	async close() {
		this.lifetime.abort();

		if (this.rpc && this.owner) {
			try {
				this.rpc.follow(this.threadId, this.owner, false);
			} catch {
				/* Closing the socket also removes this follower. */
			}
		}

		this.reset();
		this.nameListeners.clear();
	}
}

function desktopReady(state: z.infer<typeof DesktopState>) {
	if (state.unconfirmedTurnSubmissions?.length) return false;
	const status = state.threadRuntimeStatus;

	return status.type === "idle" || (status.type === "active" && !status.activeFlags?.includes("waitingOnApproval"));
}

function notReady(): PresentationResult {
	return {
		kind: "rejected",
		failure: new DeliveryFailure("Desktop task is not ready for input.", "codex_unavailable", "retry"),
	};
}
