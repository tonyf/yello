import { z } from "zod";
import { FileAgentStorage, type StartupRecord } from "@/lib/agent-storage";
import { assertDeliveryIdentity, deliveryIdentity } from "@/lib/delivery/identity";
import type { NativeAdapter } from "@/lib/delivery/offer";
import { AcknowledgeBatchInput, ReadBatchInput } from "@/lib/delivery/schemas";
import { SessionDeliveryManager } from "@/lib/delivery/session-manager";
import { CliError } from "@/lib/json-output";
import { currentRecoveryCommand } from "@/lib/recovery-command";
import { requireAgentRuntime, type AgentRuntime } from "@/lib/runtime";
import type { NativeAttachment } from "./attachment";
import type { ConnectorBinding } from "./connector-binding";
import type { NativeRegistration } from "./registration";

const Send = z.strictObject({ chat: z.uuid(), requestId: z.uuid(), content: z.string().trim().min(1).max(262144) });

const Status = z.strictObject({ chat: z.uuid().optional(), offset: z.number().int().min(0).default(0) });

const Recover = z.strictObject({ chat: z.uuid(), owner: z.string().min(1), tail: z.string().regex(/^\d+$/) });

function quote(value: string) {
	return `'${value.replaceAll("'", `'"'"'`)}'`;
}

/** Owns each manager lifetime while retaining the host's single native transport. */
export class ConnectorDelivery {
	private manager?: SessionDeliveryManager;
	private runtime?: AgentRuntime;
	private generation?: string;
	private epoch = 0;
	private transition: Promise<void> = Promise.resolve();
	private failure?: string;
	private legacy = false;
	constructor(
		private readonly storage: FileAgentStorage,
		private readonly registration: NativeRegistration,
		private readonly path: string,
		private readonly binding: ConnectorBinding,
		private readonly adapter: NativeAdapter,
		private readonly connectionReady: () => boolean = () => true,
	) {}

	bind(record: StartupRecord | NativeAttachment) {
		if (!("kind" in record)) {
			this.legacy = true;

			return;
		} // Older hooks retain their connection-only contract.

		if (this.generation === record.connection.generation && !this.failure) return;
		// A retry must finish the previous manager and auth lifetime before replacing it.
		this.reset();
		this.generation = record.connection.generation;
		this.legacy = false;
		const epoch = ++this.epoch;
		this.transition = this.transition
			.then(async () => {
				if (epoch !== this.epoch) return;

				const runtime = await requireAgentRuntime(
					{},
					{ kind: "agent-session", key: record.contextKey, source: "hook" },
				);

				try {
					if (epoch !== this.epoch) return;
					this.binding.assertCurrent();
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

					const contextVariable = this.registration.via === "codex" ? "CODEX_THREAD_ID" : "CLAUDE_CODE_SESSION_ID";
					const otherVariable = this.registration.via === "codex" ? "CLAUDE_CODE_SESSION_ID" : "CODEX_THREAD_ID";
					const commandPrefix = `${contextVariable}=${quote(record.contextKey.slice(this.registration.via.length + 1))} ${otherVariable}='' YELLO_AGENT_SESSION='' YELLO_DELIVERY_SOCKET='' YELLO_DELIVERY_TOKEN='' YELLO_NATIVE_REGISTRATION=${quote(this.path)} ${currentRecoveryCommand(["--as", record.identity.handle, "delivery"], record.serverUrl)}`;
					this.manager = new SessionDeliveryManager({
						profileId: runtime.agent.id,
						contextKey: record.contextKey,
						api: runtime.api,
						adapter: this.adapter,
						connectionReady: this.connectionReady,
						commandPrefix,
						preference: () => {
							const preference = this.storage.getDeliveryPreference(target);

							if (!preference)
								throw new CliError("Delivery preferences are unavailable.", "invalid_delivery_preference");

							return preference;
						},
						assertCurrent: () => {
							if (epoch !== this.epoch) throw new CliError("Native binding changed.", "native_binding_mismatch");
							this.binding.assertCurrent();
							runtime.assertCurrent();
						},
						fatal: (error) => {
							this.failure = error instanceof CliError ? error.code : "delivery_unavailable";
						},
					});
					this.runtime = runtime;
					this.failure = undefined;
					this.manager.start();
				} finally {
					if (this.runtime !== runtime) runtime.auth.destroy();
				}
			})
			.catch((error) => {
				if (epoch === this.epoch) this.failure = error instanceof CliError ? error.code : "delivery_unavailable";
			});
	}

	reset() {
		this.epoch++;
		this.generation = undefined;
		this.legacy = false;

		const manager = this.manager,
			runtime = this.runtime;

		this.manager = undefined;
		this.runtime = undefined;
		this.failure = undefined;
		// close() aborts synchronously before any replacement binding can submit native input.
		const closing = manager?.close();
		this.transition = Promise.allSettled([this.transition, closing]).then(() => {
			runtime?.auth.destroy();
		});
	}

	state() {
		return this.failure
			? { state: "needs_action", code: this.failure }
			: { state: this.manager ? "running" : "pending" };
	}
	private active() {
		this.binding.assertCurrent();

		if (this.legacy)
			throw new CliError(
				"Resume this session with the updated startup hook to enable session delivery.",
				"native_connector_upgrade_required",
			);

		if (this.failure)
			throw new CliError(
				"Session delivery needs attention. Resume this session after resolving the reported issue.",
				this.failure,
			);

		if (!this.manager || !this.runtime)
			throw new CliError("Session delivery is initializing. Retry shortly.", "delivery_initializing");
		this.runtime.assertCurrent();

		return { manager: this.manager, runtime: this.runtime };
	}
	async request(action: string, payload: unknown, identity: unknown) {
		const { manager, runtime } = this.active();
		assertDeliveryIdentity(deliveryIdentity(runtime), identity);

		return this.dispatch(manager, action, payload);
	}
	async nativeRequest(action: "read" | "ack", payload: unknown) {
		return this.dispatch(this.active().manager, action, payload);
	}
	private async dispatch(manager: SessionDeliveryManager, action: string, payload: unknown) {
		manager.refreshPreference();

		if (action === "status") {
			const input = Status.parse(payload);

			return manager.status(input.chat, input.offset);
		}

		if (action === "refresh") return manager.status();

		if (action === "read") {
			const input = ReadBatchInput.parse(payload);

			return manager.read(input.chat, input.batch, input.receipt);
		}

		if (action === "ack") {
			const input = AcknowledgeBatchInput.parse(payload);

			return manager.ack(input.chat, input.batch, input.receipt, input.reply);
		}

		if (action === "send") {
			const input = Send.parse(payload);

			return manager.send(input.chat, input.content, input.requestId);
		}

		if (action === "recover") {
			const input = Recover.parse(payload);

			return manager.recover(input.chat, input);
		}

		throw new CliError("Unknown delivery command.", "invalid_arguments");
	}
	async close() {
		this.reset();
		await this.transition;
	}
}
