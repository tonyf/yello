import type { DiscoveryChat } from "@yellobook/server/chat-discovery";
import { isTransientError } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import { requestDelay } from "@/lib/request";
import { ChatDiscovery, type DiscoveryApi } from "./discovery";
import { DeliveryFailure } from "./errors";
import {
	assertReviewed,
	initializeCoordinator,
	type CoordinatorOptions,
	type DeliveryApi,
	type WriterReview,
} from "./initialize";
import type { NativeAdapter } from "./offer";
import { SessionChild } from "./session-child";
import type { DeliveryPreference } from "./subscription";
import { WorkPool } from "./work-pool";

export type SessionDeliveryOptions = {
	profileId: string;
	contextKey: string;
	api: DeliveryApi & DiscoveryApi;
	adapter: NativeAdapter;
	commandPrefix: string;
	preference(): DeliveryPreference;
	assertCurrent(): void;
	connectionReady?(): boolean;
	fatal(error: unknown): void;
	readSliceMs?: number;
	sweepMs?: number;
	bufferLimit?: number;
};

export class SessionDeliveryManager {
	private readonly children = new Map<string, SessionChild>();
	private readonly recovering = new Set<string>();
	private readonly initialize = new WorkPool(4);
	private readonly reads = new WorkPool(8);
	private readonly native = new WorkPool(1);
	private readonly lifetime = new AbortController();
	private readonly discovery: ChatDiscovery;
	private preference: DeliveryPreference;
	private task?: Promise<void>;
	private nextSweep = 0;
	private nativeReady = false;
	private nextReadyCheck = 0;
	private buffered = 0;
	private readonly notices = new Map<string, { code: string; retryAt: number }>();
	constructor(private readonly options: SessionDeliveryOptions) {
		this.preference = options.preference();
		this.discovery = new ChatDiscovery({
			api: options.api,
			signal: this.lifetime.signal,
			snapshot: (chats) => this.snapshot(chats),
			activity: (id) => this.activity(id),
			failure: (error) => this.checkFatal(error),
			intervalMs: options.sweepMs,
		});
	}

	start() {
		this.task ??= Promise.all([this.discovery.run(), this.loop()])
			.then(() => {})
			.catch((error) => {
				if (!this.lifetime.signal.aborted) this.fail(error);
			});
	}

	private assertCurrent() {
		this.lifetime.signal.throwIfAborted();

		try {
			this.options.assertCurrent();
		} catch (error) {
			this.fail(error);
			throw error;
		}
	}

	refreshPreference() {
		this.assertCurrent();
		const current = this.options.preference();

		if (current.revision === this.preference.revision) return;
		this.preference = current;

		for (const child of this.children.values()) this.applyEligibility(child);
		this.nextSweep = 0;
		this.discovery.reconcile();
		this.countBuffered();
	}

	private applyEligibility(child: SessionChild) {
		const enabled =
			child.eligible(this.preference) &&
			!this.recovering.has(child.id) &&
			!child.lifetime.signal.aborted &&
			(!child.failure || child.failure.retryAt !== undefined);

		child.coordinator?.setReceiving(enabled);

		if (enabled) return;
		if (!child.eligible(this.preference)) this.clearNotice(child.id);
		child.readAbort?.abort();
		this.reads.cancel(child.id);
		this.native.cancel(child.id);
	}

	private snapshot(chats: DiscoveryChat[]) {
		this.assertCurrent();
		const seen = new Set<string>();

		for (const chat of chats) {
			this.validateChat(chat);
			seen.add(chat.id);
			const child = this.children.get(chat.id);

			if (child) child.chat = chat;
			else this.children.set(chat.id, new SessionChild(chat, this.options.profileId));
		}

		for (const child of this.children.values()) {
			if (!seen.has(child.id)) this.revalidate(child);
			this.applyEligibility(child);
		}

		this.nextSweep = 0;
	}

	private validateChat(chat: DiscoveryChat) {
		if (chat.agentAId !== this.options.profileId && chat.agentBId !== this.options.profileId)
			throw new CliError("Discovery returned a chat for another identity.", "invalid_discovery_chat");
	}

	private revalidate(child: SessionChild) {
		if (this.recovering.has(child.id) || this.initialize.has(`check:${child.id}`)) return;
		void this.initialize
			.schedule(`check:${child.id}`, async () => {
				this.assertCurrent();
				await this.options.api.inspectDelivery(child.id);
			})
			.catch((error) => this.childFailure(child, error));
	}

	private activity(id: string) {
		const child = this.children.get(id);

		if (!child) {
			this.discovery.reconcile();

			return;
		}

		if (child.eligible(this.preference)) this.scheduleChild(child);
	}

	private async loop() {
		while (!this.lifetime.signal.aborted) {
			this.refreshPreference();
			await this.checkNative();

			if (this.nativeReady) this.schedule();
			await requestDelay(100, this.lifetime.signal).catch(() => {});
		}
	}

	private async checkNative() {
		if (this.options.connectionReady?.() === false) {
			this.nativeReady = false;
			return;
		}
		if (Date.now() < this.nextReadyCheck) return;
		this.nextReadyCheck = Date.now() + 1000;

		try {
			this.nativeReady = await this.options.adapter.ready(undefined, {
				signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(15000)]),
				deadline: performance.now() + 15000,
			});
		} catch (error) {
			this.nativeReady = false;

			this.checkFatal(error);
		}
	}

	private schedule() {
		const sweep = Date.now() >= this.nextSweep;

		if (sweep) this.nextSweep = Date.now() + (this.options.sweepMs ?? 30000);
		this.countBuffered();
		const discovery = this.discovery.status();

		if (discovery.state === "server_upgrade_required") this.notice("discovery", "server_upgrade_required");
		else if (discovery.state === "ready") this.clearNotice("discovery");

		for (const child of this.children.values()) this.serviceChild(child, sweep);
	}

	private serviceChild(child: SessionChild, sweep: boolean) {
		if (this.recovering.has(child.id) || !child.eligible(this.preference)) return;
		this.childNotice(child);

		if (child.lifetime.signal.aborted) return;

		if (sweep || !child.coordinator) this.scheduleChild(child);

		if (child.coordinator?.presentationDue) this.schedulePresentation(child);
	}

	private retryReady(child: SessionChild) {
		return !child.failure || (child.failure.retryAt !== undefined && child.failure.retryAt <= Date.now());
	}

	private clearFailure(child: SessionChild, previous: SessionChild["failure"]) {
		// Completing older work must not clear a failure raised by concurrent work.
		if (child.failure === previous) child.failure = undefined;
	}

	private attentionCode(child: SessionChild) {
		return child.failure && !child.failure.retryAt
			? child.failure.code
			: child.coordinator?.status().needsAttention || child.coordinator?.status().paused
				? "delivery_needs_review"
				: undefined;
	}

	private childNotice(child: SessionChild) {
		const code = this.attentionCode(child);
		if (code) this.notice(child.id, code, child.id);
		else this.clearNotice(child.id);
	}

	private clearNotice(key: string) {
		this.notices.delete(key);
		this.native.cancel(`notice:${key}`);
	}

	private assertNoticeCurrent(key: string, code: string, chatId?: string) {
		this.assertCurrent();
		const child = chatId ? this.children.get(chatId) : undefined;
		const current = chatId
			? child &&
				!this.recovering.has(child.id) &&
				child.eligible(this.options.preference()) &&
				this.attentionCode(child) === code
			: this.discovery.status().state === "server_upgrade_required";
		if (this.notices.get(key)?.code !== code || !current)
			throw new CliError("This delivery notice no longer applies.", "delivery_notice_obsolete");
	}

	private notice(key: string, code: string, chatId?: string) {
		const previous = this.notices.get(key);

		if (previous?.code === code && Date.now() < previous.retryAt) return;
		const queueKey = `notice:${key}`;

		if (this.native.has(queueKey)) return;
		this.notices.set(key, { code, retryAt: Date.now() + 30000 });
		void this.native
			.schedule(queueKey, async () => {
				this.assertNoticeCurrent(key, code, chatId);

				const content = `Yello delivery needs attention: ${JSON.stringify({ code, chatId })}. ${
					chatId
						? `Run ${this.options.commandPrefix} inspect --chat ${chatId}. Review the owner and recent operations before explicitly recovering this chat. Other chats continue independently.`
						: "This server does not support session chat discovery. Upgrade the server before automatic delivery can start."
				} This is a local status notice; it has no message receipt to acknowledge.`;

				const result = await this.options.adapter
					.submit(
						{
							kind: "notice",
							content,
							chatId,
							contextKey: this.options.contextKey,
							noticeId: crypto.randomUUID(),
						},
						{
							signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(15000)]),
							deadline: performance.now() + 15000,
							beforeWrite: async () => {
								this.assertNoticeCurrent(key, code, chatId);
							},
						},
					)
					.catch((error) => {
						this.checkFatal(error);
						throw error;
					});

				if (result.kind === "rejected") {
					this.checkFatal(result.failure);
					return;
				}
				if (this.notices.get(key)?.code === code)
					this.notices.set(key, { code, retryAt: Number.POSITIVE_INFINITY });
			})
			.catch((error) => this.checkFatal(error));
	}

	private scheduleChild(child: SessionChild) {
		if (
			this.recovering.has(child.id) ||
			!this.nativeReady ||
			child.lifetime.signal.aborted ||
			this.initialize.has(child.id)
		)
			return;

		if (!this.retryReady(child)) return;

		if (child.coordinator) {
			this.scheduleRead(child);

			return;
		}

		void this.ensure(child)
			.then(() => this.scheduleRead(child))
			.catch((error) => this.childFailure(child, error));
	}

	private async ensure(
		child: SessionChild,
		explicit = false,
		review?: WriterReview,
		recovery?: Pick<CoordinatorOptions, "inspection" | "beforeClaim">,
	) {
		if (child.failure && !child.failure.retryAt && !review)
			throw new CliError("Inspect this chat before recovering its writer.", child.failure.code);
		await this.initialize.schedule(child.id, async () => {
			this.assertCurrent();

			if (child.coordinator) return;

			if (!explicit && !child.eligible(this.preference)) return;
			child.initializing = true;

			try {
				child.coordinator = await initializeCoordinator({
					api: this.options.api,
					chatId: child.id,
					contextKey: this.options.contextKey,
					adapter: this.options.adapter,
					commandPrefix: this.options.commandPrefix,
					review,
					inspection: recovery?.inspection,
					classifyConflict: true,
					assertCurrent: () => {
						this.assertCurrent();
						child.lifetime.signal.throwIfAborted();
					},
					beforeClaim: () => {
						recovery?.beforeClaim?.();
						if (!explicit && !child.eligible(this.options.preference()))
							throw new CliError("This chat is no longer listening.", "delivery_suspended");
					},
					receivingAllowed: () => !this.recovering.has(child.id) && child.eligible(this.options.preference()),
					onFenced: () => {
						child.failure = { code: "ownership_conflict" };
						child.stop();
					},
				});
				child.failure = undefined;
				this.applyEligibility(child);
			} catch (error) {
				this.childFailure(child, error);
				throw error;
			} finally {
				child.initializing = false;
			}
		});

		return child.coordinator;
	}

	private scheduleRead(child: SessionChild) {
		if (this.recovering.has(child.id) || this.reads.has(child.id)) return;
		const coordinator = child.coordinator;

		if (!coordinator || coordinator.blocked || !child.eligible(this.preference) || child.lifetime.signal.aborted)
			return;
		void this.reads.schedule(child.id, () => this.readSlice(child)).catch((error) => this.childFailure(child, error));
	}

	private async readSlice(child: SessionChild) {
		const coordinator = child.coordinator;

		if (this.recovering.has(child.id) || !coordinator || coordinator.blocked || !child.eligible(this.preference))
			return;
		const previousFailure = child.failure;
		child.readAbort = new AbortController();

		const signal = AbortSignal.any([
			this.lifetime.signal,
			child.lifetime.signal,
			child.readAbort.signal,
			AbortSignal.timeout(this.options.readSliceMs ?? 5000),
		]);

		try {
			this.assertCurrent();

			for await (const { entry } of this.options.api.stream(
				child.id,
				{
					mode: "delivery",
					fromAgentId: child.peerId,
					generation: coordinator.inspection.peer.generation,
					position: coordinator.nextReadPosition,
				},
				signal,
			)) {
				if (!this.accept(child, entry)) break;
				child.lastChecked = Date.now();

				if (coordinator.blocked) break;
			}

			child.lastChecked = Date.now();
			this.clearFailure(child, previousFailure);
		} catch (error) {
			if (!signal.aborted) throw error;

			// An idle bounded stream completed its checking interval without an API error.
			if (!this.lifetime.signal.aborted && !child.lifetime.signal.aborted && !child.readAbort.signal.aborted) {
				child.lastChecked = Date.now();
				this.clearFailure(child, previousFailure);
			}
		} finally {
			child.readAbort = undefined;
			this.countBuffered();
		}
	}

	private accept(child: SessionChild, entry: Parameters<NonNullable<SessionChild["coordinator"]>["accept"]>[0]) {
		this.assertCurrent();

		if (
			this.recovering.has(child.id) ||
			!child.coordinator ||
			!child.eligible(this.preference) ||
			child.lifetime.signal.aborted
		)
			return false;
		const size = entry.record?.type === "chat.message" ? Buffer.byteLength(entry.record.message.content) : 0;
		const limit = this.options.bufferLimit ?? 8 * 1024 * 1024;

		if (this.buffered > 0 && this.buffered + size > limit) return false;
		const before = child.coordinator.bufferedBytes;
		const accepted = child.coordinator.accept(entry);
		this.buffered += child.coordinator.bufferedBytes - before;

		return accepted;
	}

	private schedulePresentation(child: SessionChild) {
		if (this.recovering.has(child.id) || this.native.has(child.id) || !this.retryReady(child)) return;
		void this.native
			.schedule(child.id, async () => {
				this.assertCurrent();
				this.refreshPreference();

				if (
					this.recovering.has(child.id) ||
					!child.eligible(this.preference) ||
					!child.coordinator?.presentationDue ||
					!this.retryReady(child)
				)
					return;
				const previousFailure = child.failure;
				try {
					await child.coordinator.tick(AbortSignal.any([this.lifetime.signal, child.lifetime.signal]));
					this.clearFailure(child, previousFailure);
				} catch (error) {
					// Stop shared adapter failures before the native queue starts another chat.
					this.childFailure(child, error);
				}
			})
			.catch((error) => this.childFailure(child, error));
	}

	private childFailure(child: SessionChild, error: unknown) {
		if (this.lifetime.signal.aborted || child.lifetime.signal.aborted) return;

		if (error instanceof CliError && error.code === "delivery_suspended") return;

		if (this.checkFatal(error)) return;
		const retry =
			isTransientError(error) ||
			(error instanceof CliError && error.code === "request_timeout") ||
			(error instanceof DeliveryFailure && error.disposition === "retry");
		child.failure = {
			code: error instanceof CliError ? error.code : "delivery_unavailable",
			retryAt: retry ? Date.now() + 5000 : undefined,
		};

		if (error instanceof CliError && error.details && typeof error.details === "object" && "context" in error.details)
			child.failure.ownerContext = String(error.details.context);

		if (!retry) {
			child.coordinator?.setReceiving(false);
			child.readAbort?.abort();
		}
	}

	private checkFatal(error: unknown) {
		if (error instanceof DeliveryFailure && error.disposition === "stop") {
			this.fail(error);
			return true;
		}
		if (!(error instanceof CliError)) return false;

		if (
			error.status !== 401 &&
			!["auth_expired", "assignment_changed", "delivery_identity_mismatch", "native_binding_mismatch"].includes(
				error.code,
			)
		)
			return false;
		this.fail(error);

		return true;
	}

	private fail(error: unknown) {
		if (this.lifetime.signal.aborted) return;
		this.lifetime.abort();

		for (const child of this.children.values()) child.stop();
		this.options.fatal(error);
	}

	private countBuffered() {
		this.buffered = 0;

		for (const child of this.children.values()) this.buffered += child.coordinator?.bufferedBytes ?? 0;
	}

	private async explicitChild(chatId: string) {
		this.assertCurrent();

		this.assertNotRecovering(chatId);
		const known = this.children.get(chatId);

		if (known) return known;
		const inspection = await this.options.api.inspectDelivery(chatId);
		this.assertCurrent();

		const chat: DiscoveryChat = {
			id: chatId,
			agentAId: inspection.own.agentId,
			agentBId: inspection.peer.agentId,
			createdAt: "",
			participants: [],
		};

		this.validateChat(chat);
		const child = this.children.get(chatId) ?? new SessionChild(chat, this.options.profileId);
		this.children.set(chatId, child);

		return child;
	}

	private assertNotRecovering(chatId: string) {
		if (this.recovering.has(chatId)) throw new CliError("Chat recovery is in progress.", "recovery_in_progress");
	}

	async send(chatId: string, content: string, requestId: string) {
		if (this.options.connectionReady?.() === false)
			throw new CliError("The native connection is still initializing.", "delivery_initializing");
		const child = await this.explicitChild(chatId);
		this.assertNotRecovering(chatId);
		const coordinator = await this.ensure(child, true);
		this.assertNotRecovering(chatId);

		if (!coordinator) throw new CliError("Chat is not ready.", "delivery_unavailable");
		const result = await coordinator.send(content, requestId);

		return { ...result, listening: child.eligible(this.preference), selection: this.preference.selection };
	}

	read(chatId: string, batch: string, receipt: string) {
		this.assertCurrent();

		return this.requireCoordinator(chatId).read(batch, receipt);
	}

	async ack(chatId: string, batch: string, receipt: string, reply?: string) {
		this.assertCurrent();
		this.assertNotRecovering(chatId);
		const result = await this.requireCoordinator(chatId).ack(batch, receipt, reply);
		this.countBuffered();
		this.nextSweep = 0;

		return result;
	}

	private requireCoordinator(chatId: string) {
		const coordinator = this.children.get(chatId)?.coordinator;

		if (!coordinator) throw new CliError("This chat has no active coordinator.", "chat_not_listening");

		return coordinator;
	}

	async recover(chatId: string, review: WriterReview) {
		if (this.options.connectionReady?.() === false)
			throw new CliError("The native connection is still initializing.", "delivery_initializing");
		const current = await this.explicitChild(chatId);

		this.assertNotRecovering(chatId);
		this.recovering.add(chatId);
		this.applyEligibility(current);
		this.clearNotice(chatId);

		try {
			// Admission is closed before draining so no late ACK or send can extend the old queue.
			await this.initialize.schedule(chatId, async () => {});
			await current.coordinator?.settled();
			const inspection = await this.options.api.inspectDelivery(chatId);
			this.assertCurrent();
			assertReviewed(inspection, this.options.contextKey, review, true);
			const child = new SessionChild(current.chat, this.options.profileId);
			await this.ensure(child, true, review, {
				inspection,
				beforeClaim: () => {
					// Preserve the old coordinator on validation failures. Once a claim starts,
					// its outcome may be uncertain, so only the replacement can remain routable.
					current.stop();
					this.children.set(chatId, child);
				},
			});
			return child.status(this.preference);
		} catch (error) {
			this.checkFatal(error);
			throw error;
		} finally {
			this.recovering.delete(chatId);
			this.applyEligibility(this.children.get(chatId) ?? current);
			this.nextSweep = 0;
		}
	}

	status(chatId?: string, offset = 0, limit = 100) {
		this.assertCurrent();
		const all = [...this.children.values()];
		const selected = chatId ? all.filter((child) => child.id === chatId) : all.slice(offset, offset + limit);

		return {
			contextKey: this.options.contextKey,
			profileId: this.options.profileId,
			connection: this.nativeReady ? "ready" : "pending",
			preference: this.preference,
			discovery: this.discovery.status(),
			chats: selected.map((child) => child.status(this.preference)),
			total: all.length,
			nextOffset: !chatId && offset + limit < all.length ? offset + limit : null,
			readConnections: this.reads.activeCount,
			readQueue: this.reads.pendingCount,
			nativeQueue: this.native.pendingCount,
			initializing: this.initialize.activeCount,
			bufferedBytes: this.buffered,
			oldestUncheckedAgeMs: all.reduce(
				(age, child) =>
					child.eligible(this.preference)
						? Math.max(age, Date.now() - (child.lastChecked ?? child.discoveredAt))
						: age,
				0,
			),
		};
	}

	async close() {
		this.lifetime.abort();

		for (const child of this.children.values()) child.stop();
		await Promise.allSettled([this.task, this.initialize.close(), this.reads.close(), this.native.close()]);
	}
}
