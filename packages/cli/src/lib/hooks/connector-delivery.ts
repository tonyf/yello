import { z } from "zod";
import type { FileAgentStorage } from "@/lib/agent-storage";
import { cliCommand } from "@/lib/current-cli";
import { CODEX_HOOKS_WARNING, CodexHookAdapter } from "@/lib/delivery/codex-hooks";
import { isCodexPushAdapter } from "@/lib/delivery/codex-host";
import { assertDeliveryIdentity, deliveryIdentity } from "@/lib/delivery/identity";
import type { NativeAdapter } from "@/lib/delivery/offer";
import { PiAdapter } from "@/lib/delivery/pi";
import { AcknowledgeBatchInput, ReadBatchInput } from "@/lib/delivery/schemas";
import { SessionDeliveryManager } from "@/lib/delivery/session-manager";
import type { DeliveryStream, StreamContext } from "@/lib/delivery/stream";
import { CliError } from "@/lib/json-output";
import { requireAgentRuntime, type AgentRuntime } from "@/lib/runtime";
import type { NativeAttachment } from "./attachment";
import type { ConnectorBody } from "./connector-binding";
import type { ConnectorBinding } from "./connector-binding";
import { ProfileNameSync } from "./profile-name-sync";
import type { NativeRegistration } from "./registration";
import { SessionLifecycle } from "./session-lifecycle";

const Send = z.strictObject({ chat: z.uuid(), requestId: z.uuid(), content: z.string().trim().min(1).max(262144) });

const Status = z.strictObject({ chat: z.uuid().optional(), offset: z.number().int().min(0).default(0) });

const Recover = z.strictObject({ chat: z.uuid(), owner: z.string().min(1), tail: z.string().regex(/^\d+$/) });

export type NativeTransport = "app-server" | "desktop-ipc" | "hooks" | "channel" | "pi-extension";

export function nativeTransport(
	registration: Pick<NativeRegistration, "via" | "nativeSocket" | "desktopSocket">,
): NativeTransport {
	if (registration.via === "claude") return "channel";

	if (registration.via === "pi") return "pi-extension";

	if (registration.nativeSocket) return "app-server";

	return registration.desktopSocket ? "desktop-ipc" : "hooks";
}

/** Owns each manager lifetime while retaining the host's single native transport. */
export class ConnectorDelivery {
	private readonly lifecycle: SessionLifecycle<
		NativeAttachment,
		{ manager: SessionDeliveryManager; runtime: AgentRuntime; profile?: ProfileNameSync }
	>;
	readonly transport: NativeTransport;
	constructor(
		private readonly storage: FileAgentStorage,
		private readonly registration: NativeRegistration,
		private readonly binding: ConnectorBinding,
		private readonly adapter: NativeAdapter,
		private readonly connectionReady: () => boolean = () => true,
		private readonly stream?: DeliveryStream,
	) {
		this.transport = nativeTransport(registration);
		this.lifecycle = new SessionLifecycle({
			same: (a, b) =>
				a.contextKey === b.contextKey &&
				a.serverUrl === b.serverUrl &&
				a.assignmentRevision === b.assignmentRevision &&
				a.identity.profileId === b.identity.profileId &&
				a.identity.agentId === b.identity.agentId &&
				a.identity.assignmentRevision === b.identity.assignmentRevision &&
				a.connection.generation === b.connection.generation &&
				a.connection.registration === b.connection.registration,
			validate: () => this.binding.assertCurrent(),
			prepare: (target, assertCurrent) => this.prepare(target, assertCurrent),
			start: ({ manager, profile }) => {
				manager.start();
				profile?.start();
			},
			stop: async ({ manager, runtime, profile }) => {
				try {
					const results = await Promise.allSettled([manager.close(), profile?.close()]);

					for (const result of results) if (result.status === "rejected") throw result.reason;
				} finally {
					runtime.auth.destroy();
				}
			},
		});
	}

	bind(record: NativeAttachment) {
		this.lifecycle.bind(record);
	}
	reset() {
		this.lifecycle.reset();
	}
	invalidate(cause: unknown) {
		this.lifecycle.fail(cause);
	}
	refresh() {
		// A paused or unconfigured selection closes the stream so the agent stops expecting frames.
		if (this.stream?.attached && this.selectionPaused()) this.stream.disconnect(4004, "selection_paused");
		const current = this.lifecycle.snapshot();

		if (current.phase !== "active") return;

		try {
			current.resource.manager.refreshPreference();
		} catch (error) {
			this.lifecycle.fail(error);
		}
	}
	connectionChanged() {
		const current = this.lifecycle.snapshot();

		if (current.phase === "active") current.resource.manager.nativeChanged();
	}
	streamAttached() {
		const current = this.lifecycle.snapshot();

		if (current.phase === "active") current.resource.manager.nativeReplaced();
	}
	private preference() {
		const record = this.storage.getNativeAttachment(this.registration.contextKey ?? "");

		return record
			? this.storage.getDeliveryPreference({
					contextKey: record.contextKey,
					serverUrl: record.serverUrl,
					profileId: record.identity.profileId,
				})
			: null;
	}
	private selectionPaused() {
		const preference = this.preference();

		return preference === null || preference.paused || preference.selection.mode === "unconfigured";
	}
	/** Frames describe the bound identity and selection; the manager supplies peers and pending counts once active. */
	streamContext(): StreamContext {
		const current = this.lifecycle.snapshot();
		const manager = current.phase === "active" ? current.resource.manager : undefined;
		const record = this.storage.getNativeAttachment(this.registration.contextKey ?? "");
		const preference = this.preference();

		return {
			handle: record?.identity.handle ?? "unbound",
			selection: preference ? (preference.paused ? "paused" : preference.selection.mode) : "unconfigured",
			pending: manager?.pendingBatches() ?? 0,
			peerHandle: (peerId) => manager?.peerHandle(peerId) ?? null,
		};
	}
	/** Stream requests need the bound identity, not a running manager. */
	private attachment(identity: ConnectorBody["identity"]) {
		this.binding.assertCurrent();
		const record = this.storage.getNativeAttachment(this.registration.contextKey ?? "");

		if (!record) throw new CliError("Native binding is unavailable.", "native_binding_mismatch");
		assertDeliveryIdentity(
			{ serverUrl: record.serverUrl, agentId: record.identity.profileId, runtimeId: record.identity.agentId },
			identity,
		);

		return record;
	}

	private async prepare(record: NativeAttachment, assertCurrent: () => void) {
		const runtime = await requireAgentRuntime({}, { kind: "agent-session", key: record.contextKey, source: "hook" });

		try {
			assertCurrent();
			runtime.assertCurrent();
			assertDeliveryIdentity(deliveryIdentity(runtime), {
				serverUrl: record.serverUrl,
				agentId: record.identity.profileId,
				runtimeId: record.identity.agentId,
			});

			const target = {
				contextKey: record.contextKey,
				serverUrl: record.serverUrl,
				profileId: runtime.agent.id,
			};

			const manager = new SessionDeliveryManager({
				profileId: runtime.agent.id,
				contextKey: record.contextKey,
				api: runtime.api,
				adapter: this.adapter,
				connectionReady: this.connectionReady,
				commandPrefix: cliCommand(["delivery"]),
				preference: () => {
					const preference = this.storage.getDeliveryPreference(target);

					if (!preference)
						throw new CliError("Delivery preferences are unavailable.", "invalid_delivery_preference");

					return preference;
				},
				assertCurrent: () => {
					assertCurrent();
					this.binding.assertCurrent();
					runtime.assertCurrent();
				},
				fatal: (error) => {
					const active = this.lifecycle.snapshot();

					if (active.phase !== "active" || active.resource.manager !== manager) return;
					this.lifecycle.fail(error);
				},
			});

			const profile =
				(isCodexPushAdapter(this.adapter) || this.adapter instanceof PiAdapter) &&
				runtime.agent.kind === "ephemeral"
					? new ProfileNameSync(this.adapter, runtime, () => {
							assertCurrent();
							this.binding.assertCurrent();
						})
					: undefined;

			return { manager, runtime, profile };
		} catch (error) {
			runtime.auth.destroy();
			throw error;
		}
	}

	/** A Codex hook presents everything due at a turn boundary; the manager stays idle between hooks. */
	async drain(signal?: AbortSignal) {
		if (!(this.adapter instanceof CodexHookAdapter))
			throw new CliError("This thread delivers through the Codex app server.", "hook_transport_required");
		const current = this.lifecycle.snapshot();

		if (current.phase !== "active") return { presentations: [], ...this.state() };
		const { manager } = current.resource;
		manager.refreshPreference();
		// Clearing deferred retries before the check keeps the collector open before any presentation runs.
		manager.nativeChanged();

		if (!manager.hasDuePresentation()) return { presentations: [], ...this.state() };

		return { presentations: await this.adapter.drain({ signal }), ...this.state() };
	}

	state() {
		const current = this.lifecycle.snapshot();
		const profile = current.phase === "active" ? current.resource.profile?.status() : undefined;

		if (current.phase === "retrying")
			return {
				state: "retrying",
				transport: this.transport,
				phase: current.phase,
				code: current.code,
				attempt: current.attempt,
				retryAt: current.retryAt,
				diagnostics: this.lifecycle.diagnostics(),
			};

		return current.phase === "failed" || (current.phase === "draining" && current.code)
			? {
					state: "needs_action",
					transport: this.transport,
					code: current.code,
					phase: current.phase,
					diagnostics: this.lifecycle.diagnostics(),
				}
			: {
					state: current.phase === "active" ? "running" : "pending",
					transport: this.transport,
					phase: current.phase,
					diagnostics: this.lifecycle.diagnostics(),
					profile,
				};
	}
	private active() {
		this.binding.assertCurrent();
		const current = this.lifecycle.snapshot();

		if (current.phase === "failed")
			throw new CliError(
				"Session delivery needs attention. Resume this session after resolving the reported issue.",
				current.code,
			);

		if (current.phase !== "active")
			throw new CliError("Session delivery is initializing. Retry shortly.", "delivery_initializing");
		current.resource.runtime.assertCurrent();

		return current.resource;
	}
	async request(
		action: string,
		payload: ConnectorBody["payload"],
		identity: ConnectorBody["identity"],
		signal?: AbortSignal,
	) {
		if (action === "stream-status") {
			const record = this.attachment(identity);

			if (!this.stream) throw new CliError("This native connection has no Yello stream.", "stream_unavailable");
			const current = this.lifecycle.snapshot();

			return {
				...this.stream.status(),
				contextKey: record.contextKey,
				pending: current.phase === "active" ? current.resource.manager.pendingBatches() : 0,
			};
		}

		if (action === "ticket") {
			const record = this.attachment(identity);

			if (!this.stream) throw new CliError("This native connection has no Yello stream.", "stream_unavailable");

			if (this.selectionPaused())
				throw new CliError(
					"Incoming delivery is paused or unconfigured. Choose or resume a selection, then mint a ticket.",
					"delivery_paused",
				);

			return { ...this.stream.ticket(), contextKey: record.contextKey, activeStream: this.stream.attached };
		}

		// Health remains inspectable while the connected manager initializes or retries.
		if (action === "status" && this.lifecycle.snapshot().phase !== "active") {
			Status.parse(payload);
			this.attachment(identity);

			return {
				connection: "ready",
				...this.state(),
				warnings: this.transport === "hooks" ? [CODEX_HOOKS_WARNING] : [],
			};
		}

		const { manager, runtime } = this.active();
		assertDeliveryIdentity(deliveryIdentity(runtime), identity);

		return this.dispatch(manager, action, payload, signal);
	}
	async nativeRequest(action: "read" | "ack", payload: ConnectorBody["payload"]) {
		const manager = this.active().manager;
		manager.refreshPreference();

		if (action === "read") {
			const input = ReadBatchInput.parse(payload);

			return manager.read(input.chat, input.batch, input.receipt);
		}

		const input = AcknowledgeBatchInput.parse(payload);

		return manager.ack(input.chat, input.batch, input.receipt, input.reply);
	}
	private async dispatch(
		manager: SessionDeliveryManager,
		action: string,
		payload: ConnectorBody["payload"],
		signal?: AbortSignal,
	) {
		if (action !== "status") manager.refreshPreference();

		if (action === "status") {
			const input = Status.parse(payload);

			return {
				...manager.status(input.chat, input.offset),
				connection: "ready",
				transport: this.transport,
				initialization: this.state(),
				warnings: this.transport === "hooks" ? [CODEX_HOOKS_WARNING] : [],
			};
		}

		if (action === "refresh") return manager.status();

		if (action === "read") {
			const input = ReadBatchInput.parse(payload);

			return manager.read(input.chat, input.batch, input.receipt);
		}

		if (action === "ack") {
			const input = AcknowledgeBatchInput.parse(payload);

			return manager.ack(input.chat, input.batch, input.receipt, input.reply, signal);
		}

		if (action === "send") {
			const input = Send.parse(payload);

			return manager.send(input.chat, input.content, input.requestId, signal);
		}

		if (action === "recover") {
			const input = Recover.parse(payload);

			return manager.recover(input.chat, input, signal);
		}

		throw new CliError("Unknown delivery command.", "invalid_arguments");
	}
	async close() {
		await this.lifecycle.close();
	}
}
