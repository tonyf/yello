import type { DiscoveryChat } from "@yellobook/server/chat-discovery";
import { CliError } from "@/lib/json-output";
import { ChatDiscovery, type DiscoveryApi, type DiscoveryOptions } from "./discovery";
import { classifyLifecycleFailure } from "./errors";
import { assertReviewed, initializeCoordinator, type DeliveryApi, type WriterReview } from "./initialize";
import {
	OperationLedger,
	systemClock,
	clockDelay,
	clockDeadline,
	type LifecycleClock,
	type OperationKind,
	type ChildFailure,
	type LifecycleFault,
} from "./lifecycle-types";
import type { NativeAdapter } from "./offer";
import { SessionChild } from "./session-child";
import { CapacityLedger } from "./session-scheduler";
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
	clock?: LifecycleClock;
	drainTimeoutMs?: number;
	discovery?: (options: DiscoveryOptions) => Pick<ChatDiscovery, "run" | "status" | "reconcile">;
};

export class SessionDeliveryManager {
	private readonly children = new Map<string, SessionChild>();
	private readonly commands = new OperationLedger();
	private readonly recoveries = new OperationLedger();
	private readonly capacity: CapacityLedger;
	private readonly clock: LifecycleClock;
	private readonly lookups = new Map<string, Promise<SessionChild>>();
	private readonly lookupRetryAt = new Map<string, number>();
	private readonly cleanup = new Set<Promise<void>>();
	private readonly initialize = new WorkPool(4);
	private readonly reads = new WorkPool(8);
	private readonly native = new WorkPool(1);
	private readonly lifetime = new AbortController();
	private readonly discovery: Pick<ChatDiscovery, "run" | "status" | "reconcile">;
	private preference: DeliveryPreference;
	private task?: Promise<void>;
	private nextSweep = 0;
	private nativeReady = false;
	private nextReadyCheck = 0;
	private staleCompletions = 0;
	private lastFault?: { operation: OperationKind } & LifecycleFault;

	private readonly notices = new Map<string, { code: string; retryAt: number; queueKey: string; instance?: string }>();
	constructor(private readonly options: SessionDeliveryOptions) {
		this.preference = options.preference();
		this.clock = options.clock ?? systemClock;
		this.capacity = new CapacityLedger(options.bufferLimit ?? 8 * 1024 * 1024, () => {
			this.nextSweep = 0;
		});
		this.discovery = (options.discovery ?? ((discoveryOptions) => new ChatDiscovery(discoveryOptions)))({
			api: options.api,
			signal: this.lifetime.signal,
			snapshot: (chats) => this.snapshot(chats),
			activity: (id) => this.activity(id),
			failure: (error) => this.checkFatal(error),
			intervalMs: options.sweepMs,
			clock: this.clock,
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
	}

	private applyEligibility(child: SessionChild) {
		const enabled = child.receivingEnabled(this.preference);

		this.receiving(child, enabled);

		if (!enabled) this.capacity.cancel(child.instance);

		if (enabled) return;

		if (!child.eligible(this.preference)) this.clearNotice(child.id);
		child.readAbort?.abort();
		this.reads.cancel(child.instance);
		this.native.cancel(child.instance);
	}

	private snapshot(chats: DiscoveryChat[]) {
		this.assertCurrent();
		const seen = new Set<string>();

		for (const chat of chats) {
			this.validateChat(chat);
			seen.add(chat.id);
			const child = this.children.get(chat.id);

			if (child) child.chat = chat;
			else if ((this.lookupRetryAt.get(chat.id) ?? 0) <= this.clock.now())
				void this.explicitChild(chat.id).catch((error) => this.discoveryFailure(chat, error));
		}

		for (const child of this.children.values()) {
			if (!seen.has(child.id)) this.revalidate(child);
			this.applyEligibility(child);
		}

		this.nextSweep = 0;
	}

	private discoveryFailure(chat: DiscoveryChat, error: unknown) {
		if (this.lifetime.signal.aborted) return;
		const fault = classifyLifecycleFailure(error, "initialize", this.clock.now());

		if (fault.disposition !== "review") {
			this.checkFatal(error);

			return;
		}

		// Discovery already verified participation. Keep actionable inspection
		// failures visible even though no writer has been initialized yet.
		const child = this.children.get(chat.id) ?? new SessionChild(chat, this.options.profileId, this.clock.now());
		this.children.set(chat.id, child);
		this.lookupRetryAt.delete(chat.id);
		this.childFailure(child, error, "initialize");
	}

	private validateChat(chat: DiscoveryChat) {
		if (chat.agentAId !== this.options.profileId && chat.agentBId !== this.options.profileId)
			throw new CliError("Discovery returned a chat for another identity.", "invalid_discovery_chat");
	}

	private revalidate(child: SessionChild) {
		if (
			child.recovering ||
			!child.retryReady("check", this.clock.now()) ||
			this.initialize.has(`check:${child.instance}`)
		)
			return;
		void this.initialize
			.schedule(`check:${child.instance}`, async () => {
				this.assertCurrent();
				const previous = child.failureFor("check");
				await this.options.api.inspectDelivery(child.id);
				this.assertChild(child);
				this.childSucceeded(child, "check", previous);
			})
			.catch((error) => this.childFailure(child, error, "check"));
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
			await clockDelay(this.clock, 100, this.lifetime.signal);
		}
	}

	private async checkNative() {
		if (this.options.connectionReady?.() === false) {
			this.nativeReady = false;

			return;
		}

		if (this.clock.now() < this.nextReadyCheck) return;
		this.nextReadyCheck = this.clock.now() + 1000;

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
		const sweep = this.clock.now() >= this.nextSweep;

		if (sweep) this.nextSweep = this.clock.now() + (this.options.sweepMs ?? 30000);

		const discovery = this.discovery.status();

		if (discovery.state === "server_upgrade_required") this.notice("discovery", "server_upgrade_required");
		else if (discovery.state === "ready") this.clearNotice("discovery");

		for (const child of this.children.values()) this.serviceChild(child, sweep);
	}

	private serviceChild(child: SessionChild, sweep: boolean) {
		if (child.recovering || child.lifetime.signal.aborted) return;
		const checkRetry = child.failureFor("check")?.retryAt;

		if (checkRetry !== undefined && checkRetry <= this.clock.now()) this.revalidate(child);

		if (!child.eligible(this.preference)) return;
		this.childNotice(child);
		const readRetry = child.failureFor("read")?.retryAt;

		if (sweep || !child.coordinator || (readRetry !== undefined && readRetry <= this.clock.now()))
			this.scheduleChild(child);

		child.coordinator?.advanceTime();

		if (child.coordinator?.blocked) child.readAbort?.abort();

		if (child.coordinator?.presentationDue) this.schedulePresentation(child);
	}

	private assertChild(child: SessionChild) {
		this.assertCurrent();
		child.lifetime.signal.throwIfAborted();

		if (this.children.get(child.id) !== child) throw new CliError("Chat instance changed.", "chat_not_listening");
	}

	private receiving(child: SessionChild, enabled: boolean) {
		child.coordinator?.setReceiving(enabled);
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
		const notice = this.notices.get(key);
		this.notices.delete(key);

		if (notice) this.native.cancel(notice.queueKey);
	}

	private assertNoticeCurrent(
		key: string,
		notice: { code: string; queueKey: string; instance?: string },
		chatId?: string,
	) {
		this.assertCurrent();
		const child = chatId ? this.children.get(chatId) : undefined;

		const current = chatId
			? child &&
				!child.recovering &&
				child.eligible(this.options.preference()) &&
				child.instance === notice.instance &&
				this.attentionCode(child) === notice.code
			: this.discovery.status().state === "server_upgrade_required";

		if (this.notices.get(key) !== notice || !current)
			throw new CliError("This delivery notice no longer applies.", "delivery_notice_obsolete");
	}

	private notice(key: string, code: string, chatId?: string) {
		const previous = this.notices.get(key);

		if (previous?.code === code && this.clock.now() < previous.retryAt) return;

		if (previous?.code === code && this.native.has(previous.queueKey)) return;
		this.clearNotice(key);
		const queueKey = `notice:${crypto.randomUUID()}`;

		const notice = {
			code,
			retryAt: this.clock.now() + 30000,
			queueKey,
			instance: chatId ? this.children.get(chatId)?.instance : undefined,
		};

		this.notices.set(key, notice);
		void this.native
			.schedule(queueKey, async () => {
				this.assertNoticeCurrent(key, notice, chatId);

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
								this.assertNoticeCurrent(key, notice, chatId);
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

				if (this.notices.get(key) === notice) notice.retryAt = Number.POSITIVE_INFINITY;
			})
			.catch((error) => this.checkFatal(error));
	}

	private scheduleChild(child: SessionChild) {
		if (child.recovering || !this.nativeReady || child.lifetime.signal.aborted || this.initialize.has(child.instance))
			return;

		if (!child.automatic("initialize", this.preference, this.clock.now()).allowed) return;

		if (child.coordinator) {
			this.scheduleRead(child);

			return;
		}

		void this.ensure(child)
			.then(() => this.scheduleRead(child))
			.catch(() => {});
	}

	private async ensure(child: SessionChild, explicit = false) {
		if (child.failure && !child.failure.retryAt)
			throw new CliError("Inspect this chat before recovering its writer.", child.failure.code);

		const outcome = await this.initialize.schedule(child.instance, async () => {
			this.assertChild(child);

			if (child.coordinator) return;
			child.assertAdmission();

			if (!explicit && !child.eligible(this.preference)) return;
			child.beginInitialization();
			const scope = child.coordinatorScope();

			try {
				const coordinator = await initializeCoordinator({
					...this.coordinatorOptions(child, scope),
					beforeClaim: () => {
						if (!explicit && !child.eligible(this.options.preference()))
							throw new CliError("This chat is no longer listening.", "delivery_suspended");
					},
				});

				this.assertChild(child);
				child.install(coordinator);
				this.applyEligibility(child);
			} catch (error) {
				this.childFailure(child, error, "initialize");
				throw error;
			} finally {
				child.finishInitialization();
			}
		});

		if (outcome.kind === "cancelled-before-start")
			throw new CliError("Chat initialization canceled.", "delivery_suspended");

		return child.coordinator;
	}

	private coordinatorOptions(child: SessionChild, scope: () => void) {
		return {
			api: this.options.api,
			chatId: child.id,
			contextKey: this.options.contextKey,
			adapter: this.options.adapter,
			commandPrefix: this.options.commandPrefix,
			classifyConflict: true,
			now: () => this.clock.now(),
			onBufferedChange: (delta: number) => {
				if (delta > 0) this.capacity.consume(child.instance, delta);
				else this.capacity.release(child.instance, -delta);
			},
			assertCurrent: () => {
				this.assertChild(child);
				scope();
			},
			receivingAllowed: () => child.receivingEnabled(this.options.preference()),
			onFenced: () => {
				try {
					scope();
				} catch {
					return;
				}

				if (this.children.get(child.id) !== child || child.lifetime.signal.aborted) return;

				if (child.coordinator) child.coordinator.paused = true;
				child.failed("present", { code: "ownership_conflict" });
				this.applyEligibility(child);
			},
		};
	}

	private readAllowed(child: SessionChild) {
		return child.automatic("read", this.preference, this.clock.now(), this.capacity.wait(child.instance)).allowed;
	}
	private scheduleRead(child: SessionChild) {
		if (!this.readAllowed(child) || this.reads.has(child.instance)) return;
		void this.reads
			.schedule(child.instance, () => this.readSlice(child))
			.catch((error) => this.childFailure(child, error, "read"));
	}

	private markChecked(child: SessionChild) {
		child.checked(this.clock.now(), this.clock.wallNow?.() ?? Date.now());
	}

	private async readSlice(child: SessionChild) {
		const coordinator = child.coordinator;

		if (!coordinator || !this.readAllowed(child)) return;

		const previousFailure = child.failureFor("read");
		child.readAbort = new AbortController();

		const deadline = clockDeadline(this.clock, this.options.readSliceMs ?? 5000);

		const signal = AbortSignal.any([
			this.lifetime.signal,
			child.lifetime.signal,
			child.readAbort.signal,
			deadline.signal,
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
				this.markChecked(child);

				if (coordinator.blocked) break;
			}

			this.markChecked(child);
			this.childSucceeded(child, "read", previousFailure);
		} catch (error) {
			if (!this.completionCurrent(child)) return;

			if (!signal.aborted) {
				this.capacity.cancel(child.instance);
				throw error;
			}

			// An idle bounded stream completed its checking interval without an API error.
			if (!child.readAbort.signal.aborted) {
				this.markChecked(child);
				this.childSucceeded(child, "read", previousFailure);
			}
		} finally {
			deadline.cancel();
			child.readAbort = undefined;
		}
	}

	private accept(child: SessionChild, entry: Parameters<NonNullable<SessionChild["coordinator"]>["accept"]>[0]) {
		this.assertChild(child);

		if (!child.coordinator || !this.readAllowed(child)) return false;

		const size = entry.record?.type === "chat.message" ? Buffer.byteLength(entry.record.message.content) : 0;

		if (!this.capacity.reserve(child.instance, entry.position, size)) return false;
		const before = child.coordinator.bufferedBytes;
		let accepted: boolean;

		try {
			accepted = child.coordinator.accept(entry);
		} catch (error) {
			this.capacity.cancel(child.instance);
			throw error;
		}

		if (child.coordinator.bufferedBytes === before) this.capacity.consume(child.instance, 0);

		return accepted;
	}

	private schedulePresentation(child: SessionChild) {
		if (this.native.has(child.instance) || !child.automatic("present", this.preference, this.clock.now()).allowed)
			return;
		void this.native
			.schedule(child.instance, async () => {
				this.assertChild(child);
				this.refreshPreference();

				if (!child.coordinator || !child.automatic("present", this.preference, this.clock.now()).allowed) return;
				const previousFailure = child.failureFor("present");

				try {
					await child.coordinator.tick(AbortSignal.any([this.lifetime.signal, child.lifetime.signal]));
					this.childSucceeded(child, "present", previousFailure);
				} catch (error) {
					// Stop shared adapter failures before the native queue starts another chat.
					this.childFailure(child, error, "present");
				}
			})
			.catch((error) => this.childFailure(child, error, "present"));
	}

	private completionCurrent(child: SessionChild) {
		if (this.lifetime.signal.aborted || child.lifetime.signal.aborted || this.children.get(child.id) !== child) {
			this.staleCompletions++;

			return false;
		}

		return true;
	}

	private childSucceeded(child: SessionChild, operation: OperationKind, previous: ChildFailure | undefined) {
		if (!this.completionCurrent(child)) return;

		if (!child.succeeded(operation, previous)) this.staleCompletions++;
	}

	private childFailure(child: SessionChild, error: unknown, operation: OperationKind = "initialize") {
		if (!this.completionCurrent(child)) return;

		const fault = classifyLifecycleFailure(error, operation, this.clock.now());
		this.lastFault = { operation, ...fault };

		if (fault.disposition === "ignore") return;

		if (fault.disposition === "stop") {
			this.fail(error);

			return;
		}

		if (fault.disposition === "retire") {
			this.retire(child);

			return;
		}

		const failure = { code: fault.code, retryAt: fault.retryAt, ownerContext: undefined as string | undefined };

		if (error instanceof CliError && error.details && typeof error.details === "object" && "context" in error.details)
			failure.ownerContext = String(error.details.context);
		child.failed(operation, failure);

		if (fault.disposition === "review") this.applyEligibility(child);
	}

	private checkFatal(error: unknown) {
		if (classifyLifecycleFailure(error, "check", this.clock.now()).disposition !== "stop") return false;
		this.fail(error);

		return true;
	}

	private fail(error: unknown) {
		if (this.lifetime.signal.aborted) return;
		this.lifetime.abort();

		for (const child of this.children.values()) this.retire(child);

		try {
			this.options.fatal(error);
		} catch {
			/* Failure reporting must not escape a timer or completion. */
		}
	}

	private retire(child: SessionChild) {
		if (this.children.get(child.id) !== child) return;
		const coordinator = child.coordinator;
		child.stop();
		this.children.delete(child.id);
		this.clearNotice(child.id);
		this.initialize.cancel(child.instance);
		this.initialize.cancel(`check:${child.instance}`);
		this.reads.cancel(child.instance);
		this.native.cancel(child.instance);
		this.capacity.cancel(child.instance);

		const cleanup = Promise.allSettled([
			coordinator?.settled(),
			this.commands.drain(child.id),
			this.recoveries.drain(child.id),
		]).then(() => {
			this.capacity.retire(child.instance);
			this.nextSweep = 0;
		});

		this.cleanup.add(cleanup);
		void cleanup.finally(() => this.cleanup.delete(cleanup));
	}

	private explicitChild(chatId: string, recovery = false): Promise<SessionChild> {
		this.assertCurrent();
		const known = this.children.get(chatId);

		if (known) {
			if (recovery) known.assertRecoveryAdmission();
			else known.assertAdmission();

			return Promise.resolve(known);
		}

		const pending = this.lookups.get(chatId);

		if (pending) return pending;

		const lookup = (async () => {
			let child: SessionChild | undefined;

			const outcome = await this.initialize.schedule(`lookup:${chatId}`, async () => {
				this.assertCurrent();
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
				child = new SessionChild(chat, this.options.profileId, this.clock.now());
				this.children.set(chatId, child);
				this.lookupRetryAt.delete(chatId);
			});

			if (outcome.kind === "cancelled-before-start" || !child)
				throw new CliError("Chat lookup canceled.", "delivery_suspended");

			return child;
		})()
			.catch((error) => {
				this.lookupRetryAt.set(chatId, this.clock.now() + 5000);

				if (this.lookupRetryAt.size > 1000) this.lookupRetryAt.delete(this.lookupRetryAt.keys().next().value!);
				throw error;
			})
			.finally(() => this.lookups.delete(chatId));

		this.lookups.set(chatId, lookup);

		return lookup;
	}

	async send(chatId: string, content: string, requestId: string) {
		this.assertCurrent();
		this.children.get(chatId)?.assertWriterAdmission();
		const settle = this.commands.admit(chatId);

		try {
			if (this.options.connectionReady?.() === false)
				throw new CliError("The native connection is still initializing.", "delivery_initializing");
			const child = await this.explicitChild(chatId);
			this.assertChild(child);
			child.assertWriterAdmission();
			const coordinator = await this.ensure(child, true);
			this.assertChild(child);
			child.assertWriterAdmission();

			if (!coordinator) throw new CliError("Chat is not ready.", "delivery_unavailable");

			const result = await coordinator.send(content, requestId).catch((error) => {
				this.childFailure(child, error, "send");
				throw error;
			});

			return { ...result, listening: child.eligible(this.preference), selection: this.preference.selection };
		} finally {
			settle();
		}
	}

	read(chatId: string, batch: string, receipt: string) {
		this.assertCurrent();

		return this.requireCoordinator(chatId).read(batch, receipt);
	}

	async ack(chatId: string, batch: string, receipt: string, reply?: string) {
		this.assertCurrent();
		const child = this.children.get(chatId);
		child?.assertWriterAdmission();
		const coordinator = this.requireCoordinator(chatId);
		const settle = this.commands.admit(chatId);

		try {
			const result = await coordinator.ack(batch, receipt, reply).catch((error) => {
				if (child) this.childFailure(child, error, "ack");
				throw error;
			});

			this.nextSweep = 0;

			return result;
		} finally {
			settle();
		}
	}

	private requireCoordinator(chatId: string) {
		const coordinator = this.children.get(chatId)?.coordinator;

		if (!coordinator) throw new CliError("This chat has no active coordinator.", "chat_not_listening");

		return coordinator;
	}

	async recover(chatId: string, review: WriterReview) {
		this.assertCurrent();
		const settle = this.recoveries.admit(chatId);

		try {
			return await this.recoverChild(chatId, review);
		} finally {
			settle();
		}
	}

	private async recoverChild(chatId: string, review: WriterReview) {
		if (this.options.connectionReady?.() === false)
			throw new CliError("The native connection is still initializing.", "delivery_initializing");
		const child = this.children.get(chatId) ?? (await this.explicitChild(chatId, true));
		this.assertChild(child);
		child.beginRecovery();
		this.applyEligibility(child);
		this.clearNotice(chatId);
		let drainPending = false;

		const drained = Promise.allSettled([
			this.commands.drain(chatId),
			this.initialize.settled(child.instance),
			this.initialize.settled(`check:${child.instance}`),
			this.native.settled(child.instance),
			this.reads.settled(child.instance),
		]).then(async () => {
			await child.coordinator?.settled();
		});

		let cancelTimeout = () => {};

		try {
			await Promise.race([
				drained,
				new Promise<never>((_, reject) => {
					cancelTimeout = this.clock.schedule(this.clock.now() + (this.options.drainTimeoutMs ?? 15000), () => {
						drainPending = true;
						reject(
							new CliError(
								"Chat operations are still draining. Retry recovery after they settle.",
								"recovery_drain_pending",
							),
						);
					});
				}),
			]);
			cancelTimeout();
			this.assertChild(child);
			child.validateRecovery();
			const inspection = await this.options.api.inspectDelivery(chatId);
			this.assertChild(child);
			assertReviewed(inspection, this.options.contextKey, review, true);
			// Reserve a coordinator lifetime whose scope only changes at claim dispatch.
			let scope = child.coordinatorScope();

			const coordinator = await initializeCoordinator({
				...this.coordinatorOptions(child, () => scope()),
				inspection,
				review,
				beforeClaim: () => {
					this.assertChild(child);
					this.capacity.retire(child.instance);
					child.claimRecovery();
					scope = child.coordinatorScope();
				},
			});

			this.assertChild(child);
			child.install(coordinator);

			return child.status(this.preference, this.clock.now(), this.capacity.wait(child.instance));
		} catch (error) {
			this.failRecovery(child, error, drainPending);

			if (drainPending)
				void drained
					.then(() => {
						// Keep mutation admission closed until another explicit reviewed recovery.
						child.completePendingDrain();

						if (this.children.get(chatId) === child && !this.lifetime.signal.aborted)
							this.applyEligibility(child);
					})
					.catch((failure) => this.checkFatal(failure));
			throw error;
		} finally {
			cancelTimeout();

			if (this.children.get(chatId) === child && !this.lifetime.signal.aborted) this.applyEligibility(child);
			this.nextSweep = 0;
		}
	}

	private failRecovery(child: SessionChild, error: unknown, drainPending: boolean) {
		if (classifyLifecycleFailure(error, "initialize", this.clock.now()).disposition === "retire") {
			this.retire(child);

			return;
		}

		this.checkFatal(error);
		child.failRecovery({ code: error instanceof CliError ? error.code : "delivery_unavailable" }, drainPending);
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
			chats: selected.map((child) =>
				child.status(this.preference, this.clock.now(), this.capacity.wait(child.instance)),
			),
			total: all.length,
			nextOffset: !chatId && offset + limit < all.length ? offset + limit : null,
			readConnections: this.reads.activeCount,
			readQueue: this.reads.pendingCount,
			nativeQueue: this.native.pendingCount,
			initializing: this.initialize.activeCount,
			bufferedBytes: this.capacity.snapshot().buffered,
			reservedBytes: this.capacity.snapshot().reserved,
			diagnostics: { staleCompletions: this.staleCompletions, lastFault: this.lastFault },
			oldestUncheckedAgeMs: all.reduce(
				(age, child) =>
					child.eligible(this.preference)
						? Math.max(age, this.clock.now() - (child.lastCheckedAt ?? child.discoveredAt))
						: age,
				0,
			),
		};
	}

	async close() {
		this.lifetime.abort();

		for (const child of this.children.values()) this.retire(child);
		await Promise.allSettled([
			this.task,
			this.initialize.close(),
			this.reads.close(),
			this.native.close(),
			this.commands.drain(),
			this.recoveries.drain(),
			...this.lookups.values(),
			...this.cleanup,
		]);
	}
}
