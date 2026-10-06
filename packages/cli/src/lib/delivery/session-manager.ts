import type { DiscoveryChat } from "@yellobook/server/chat-discovery";
import { z } from "zod";
import { CliError } from "@/lib/json-output";
import { requestScope } from "@/lib/request";
import { assertCommandActive, commandBudget, waitForCommand } from "./command-budget";
import { ControlAdmission } from "./control-admission";
import { ChatDiscovery, type DiscoveryApi, type DiscoveryOptions } from "./discovery";
import { classifyLifecycleFailure } from "./errors";
import { type InboxApi, InboxLane } from "./inbox-lane";
import {
	assertReviewed,
	initializeCoordinator,
	uncertainRecovery,
	type DeliveryApi,
	type WriterReview,
} from "./initialize";
import {
	OperationLedger,
	systemClock,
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
import { WakeSignal } from "./wake-signal";
import { WorkPool } from "./work-pool";

export type SessionDeliveryOptions = {
	profileId: string;
	contextKey: string;
	api: DeliveryApi & DiscoveryApi & InboxApi;
	adapter: NativeAdapter;
	commandPrefix: string;
	preference(): DeliveryPreference;
	assertCurrent(): void;
	connectionReady?(): boolean;
	fatal(cause: unknown): void;
	readSliceMs?: number;
	sweepMs?: number;
	bufferLimit?: number;
	clock?: LifecycleClock;
	drainTimeoutMs?: number;
	discovery?: (options: DiscoveryOptions) => Pick<ChatDiscovery, "run" | "status" | "reconcile">;
};

export class SessionDeliveryManager {
	private readonly children = new Map<string, SessionChild>();
	private readonly instances = new Map<string, SessionChild>();
	private readonly commands = new OperationLedger();
	private readonly recoveries = new OperationLedger();
	private readonly capacity: CapacityLedger;
	private readonly clock: LifecycleClock;
	private readonly lookups = new Map<
		string,
		{ key: string; lifetime: AbortController; demand: number; child?: SessionChild }
	>();
	private readonly foreground = new Map<string, number>();
	private readonly traversals = new Set<number>();
	private readonly retirementBarriers = new Map<string, number>();
	private lastTraversal = 0;
	private lastApplied = 0;
	private readonly effects = {
		initialize: { inspections: 0, claims: 0 },
		check: { inspections: 0 },
		recovery: { inspections: 0, claims: 0 },
		lookup: { inspections: 0 },
	};
	private readonly cleanup = new Set<Promise<void>>();
	private readonly control: ControlAdmission;
	private readonly reads = new WorkPool(8);
	private readonly native = new WorkPool(1);
	private readonly lifetime = new AbortController();
	private readonly discovery: Pick<ChatDiscovery, "run" | "status" | "reconcile">;
	private readonly inbox: InboxLane;
	private preference: DeliveryPreference;
	private task?: Promise<void>;
	private readonly wake = new WakeSignal();
	private readonly dirty = new Map<SessionChild, boolean>();
	private readonly childTimers = new Map<SessionChild, () => void>();
	private readonly presentationRetry = new WeakMap<SessionChild, number>();
	private unwatchNative?: () => void;
	private nextSweep = 0;
	private nativeReady = false;
	private nativeCheck?: Promise<void>;
	private nextReadyCheck = 0;
	private staleCompletions = 0;
	private lastFault?: { operation: OperationKind } & LifecycleFault;

	private readonly notices = new Map<string, { code: string; retryAt: number; queueKey: string; instance?: string }>();
	constructor(private readonly options: SessionDeliveryOptions) {
		this.preference = options.preference();
		this.clock = options.clock ?? systemClock;
		this.control = new ControlAdmission(this.clock);
		this.capacity = new CapacityLedger(options.bufferLimit ?? 8 * 1024 * 1024, (instance) => {
			const child = this.instances.get(instance);

			if (child) this.changed(child, true);
		});
		this.discovery = (options.discovery ?? ((discoveryOptions) => new ChatDiscovery(discoveryOptions)))({
			api: options.api,
			signal: this.lifetime.signal,
			snapshot: (chats, traversal) => this.snapshot(chats, traversal),
			traversalStarted: (traversal) => {
				this.traversals.add(traversal);
				this.lastTraversal = Math.max(this.lastTraversal, traversal);
			},
			traversalFinished: (traversal) => this.finishTraversal(traversal),
			activity: (id) => this.activity(id),
			inboxActivity: () => this.inbox.activity(),
			changed: () => this.wake.wake(),
			failure: (error) => {
				// Discovery's chats:list denial must not revoke independent events:subscribe authority.
				if (error instanceof CliError && error.status === 403 && error.code === "http_403") return;
				this.checkFatal(error);
			},
			intervalMs: options.sweepMs,
			clock: this.clock,
		});
		this.inbox = new InboxLane({
			api: options.api,
			adapter: options.adapter,
			commandPrefix: options.commandPrefix,
			contextKey: options.contextKey,
			clock: this.clock,
			// Shares the native queue, so event and chat presentations never interleave.
			present: (run) => this.native.schedule("inbox", run),
			presentable: () => this.nativeReady && !this.preference.paused,
			assertCurrent: () => this.assertCurrent(),
			fatal: this.fail.bind(this),
			readSliceMs: options.readSliceMs,
			sweepMs: options.sweepMs,
		});
	}

	start() {
		if (this.task || this.lifetime.signal.aborted) return;
		this.unwatchNative = this.options.adapter.onReadinessChange?.(() => this.nativeChanged());
		this.task ??= Promise.all([this.discovery.run(), this.loop(), this.inbox.run(this.lifetime.signal)])
			.then(() => {})
			.catch((error) => {
				if (!this.lifetime.signal.aborted) this.fail(error);
			});
	}

	nativeChanged() {
		if (this.lifetime.signal.aborted) return;
		this.nextReadyCheck = 0;

		for (const child of this.children.values()) {
			this.presentationRetry.delete(child);
			// A readiness change makes a deferred presentation retry stale.
			const deferred = child.failureFor("present");

			if (deferred?.retryAt !== undefined) child.succeeded("present", deferred);
			this.changed(child, true);
		}

		this.inbox.activity();
		this.wake.wake();
	}

	/** A new stream owner has not seen batches the previous destination presented. */
	nativeReplaced() {
		if (this.lifetime.signal.aborted) return;
		this.inbox.renewPresentation();

		for (const child of this.children.values()) {
			const coordinator = child.coordinator;

			if (!coordinator) continue;
			void coordinator
				.renewPresentation()
				.then(() => {
					if (this.lifetime.signal.aborted || this.children.get(child.id) !== child) return;
					this.presentationRetry.delete(child);
					this.changed(child, true);
					this.wake.wake();
				})
				.catch(() => {});
		}

		this.nativeChanged();
	}

	peerHandle(peerId: string) {
		for (const child of this.children.values()) {
			const participant = child.chat.participants.find((entry) => entry.id === peerId);

			if (participant) return participant.handle;
		}

		return null;
	}

	pendingBatches() {
		let pending = 0;

		for (const child of this.children.values()) if (child.coordinator?.batch) pending++;

		return pending + (this.inbox.batch ? 1 : 0);
	}

	private stopWatchingNative() {
		this.unwatchNative?.();
		this.unwatchNative = undefined;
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
		this.inbox.activity();
		this.nextSweep = 0;
		this.discovery.reconcile();
		this.wake.wake();
	}

	private applyEligibility(child: SessionChild) {
		this.changed(child, true);
		const enabled = child.receivingEnabled(this.preference);
		this.updateInitializationDemand(child);

		this.receiving(child, enabled);

		if (!enabled) this.capacity.cancel(child.instance);

		if (enabled) return;

		if (!child.eligible(this.preference)) this.clearNotice(child.id);
		child.readAbort?.abort();
		this.reads.cancel(child.instance);
		this.native.cancel(child.instance);
	}

	private finishTraversal(traversal: number) {
		this.traversals.delete(traversal);

		for (const [id, barrier] of this.retirementBarriers) {
			if (![...this.traversals].some((pending) => pending <= barrier)) this.retirementBarriers.delete(id);
		}
	}

	private snapshot(chats: DiscoveryChat[], traversal: number) {
		this.assertCurrent();

		if (!this.traversals.has(traversal) || traversal <= this.lastApplied) {
			this.staleCompletions++;

			return;
		}

		const seen = new Map<string, DiscoveryChat>();

		// Validate the complete input before publishing any metadata or omissions.
		for (const chat of chats) {
			this.validateChat(chat, seen.get(chat.id) ?? this.children.get(chat.id)?.chat);
			seen.set(chat.id, chat);
		}

		this.lastApplied = traversal;

		for (const chat of seen.values()) {
			const child = this.children.get(chat.id);

			if (child) child.chat = chat;
			else if (traversal > (this.retirementBarriers.get(chat.id) ?? 0))
				this.addChild(new SessionChild(chat, this.options.profileId, this.clock.now()));
			else this.staleCompletions++;
		}

		for (const child of this.children.values()) {
			if (!seen.has(child.id)) this.revalidate(child);
			this.applyEligibility(child);

			if (!child.coordinator) this.scheduleChild(child);
		}

		this.nextSweep = 0;
		this.wake.wake();
	}

	private addChild(child: SessionChild) {
		this.children.set(child.id, child);
		this.instances.set(child.instance, child);
		this.changed(child, true);
	}

	private validateChat(chat: DiscoveryChat, previous?: DiscoveryChat) {
		if (
			chat.agentAId === chat.agentBId ||
			(chat.agentAId !== this.options.profileId && chat.agentBId !== this.options.profileId) ||
			(previous && !this.sameParticipants(chat, previous))
		)
			throw new CliError("Discovery returned inconsistent chat participants.", "invalid_discovery_chat");
	}

	private sameParticipants(chat: DiscoveryChat, previous: DiscoveryChat) {
		return (
			(chat.agentAId === previous.agentAId && chat.agentBId === previous.agentBId) ||
			(chat.agentAId === previous.agentBId && chat.agentBId === previous.agentAId)
		);
	}

	private revalidate(child: SessionChild) {
		if (child.recovering || !child.retryReady("check", this.clock.now())) return;
		this.control.offer(
			`check:${child.instance}`,
			"membership",
			async () => {
				this.assertChild(child);

				if (child.recovering || !child.retryReady("check", this.clock.now())) return;
				const previous = child.failureFor("check");
				this.effects.check.inspections++;

				const inspection = await requestScope.run(child.lifetime.signal, () =>
					this.options.api.inspectDelivery(child.id),
				);

				this.assertChild(child);
				this.validateInspection(child, inspection);
				this.childSucceeded(child, "check", previous);
			},
			(error) => this.childFailure(child, error, "check"),
			!!child.coordinator || this.commands.has(child.id),
		);
	}

	private activity(id: string) {
		const child = this.children.get(id);

		if (!child) {
			this.discovery.reconcile();

			return;
		}

		if (child.eligible(this.preference)) this.scheduleChild(child, true);
	}

	private async loop() {
		while (!this.lifetime.signal.aborted) {
			if (this.clock.now() >= this.nextSweep) this.refreshPreference();

			if (!this.nativeCheck && this.clock.now() >= this.nextReadyCheck)
				this.nativeCheck = this.checkNative()
					.catch((error) => this.fail(error))
					.finally(() => {
						this.nativeCheck = undefined;
						this.wake.wake();
					});

			this.schedule();
			await this.wake.wait(
				this.clock,
				Math.min(this.nextSweep, this.nativeCheck ? Infinity : this.nextReadyCheck),
				this.lifetime.signal,
			);
		}
	}

	private async checkNative() {
		// Adapters with notifications only need a slow repair check. Other adapters retain a readiness retry.
		this.nextReadyCheck = this.clock.now() + (this.options.adapter.onReadinessChange ? 30000 : 1000);
		const previous = this.nativeReady;

		if (this.options.connectionReady?.() === false) {
			this.nativeReady = false;

			return;
		}

		try {
			this.nativeReady = await this.options.adapter.ready(undefined, {
				signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(15000)]),
				deadline: performance.now() + 15000,
			});
		} catch (error) {
			this.nativeReady = false;

			this.checkFatal(error);
		}

		if (this.nativeReady !== previous) for (const child of this.children.values()) this.changed(child, true);
	}

	private schedule() {
		const sweep = this.clock.now() >= this.nextSweep;

		if (sweep) this.nextSweep = this.clock.now() + (this.options.sweepMs ?? 30000);

		const discovery = this.discovery.status();

		if (discovery.state === "server_upgrade_required") this.notice("discovery", "server_upgrade_required");
		else if (discovery.state === "ready") this.clearNotice("discovery");

		if (sweep) for (const child of this.children.values()) this.dirty.set(child, true);

		const pending = [...this.dirty];
		this.dirty.clear();

		for (const [child, read] of pending) {
			this.serviceChild(child, read);
			this.armChild(child);
		}
	}

	private changed(child: SessionChild, read = false) {
		if (this.lifetime.signal.aborted || this.children.get(child.id) !== child) return;
		this.dirty.set(child, read || this.dirty.get(child) === true);
		this.wake.wake();
	}

	private armChild(child: SessionChild) {
		this.childTimers.get(child)?.();
		this.childTimers.delete(child);

		if (child.recovering || child.lifetime.signal.aborted) return;
		const now = this.clock.now();
		let at = Infinity;

		for (const operation of ["check", "initialize", "read", "present"] as const) {
			const retry = child.failureFor(operation)?.retryAt;

			if (retry !== undefined && retry > now && (operation === "check" || child.eligible(this.preference)))
				at = Math.min(at, retry);
		}

		at = Math.min(at, this.batchDeadline(child));

		const notice = this.notices.get(child.id);

		if (notice && notice.retryAt > now) at = Math.min(at, notice.retryAt);

		// A due effect is already queued or waiting for a readiness/completion signal.
		if (Number.isFinite(at) && at > now)
			this.childTimers.set(
				child,
				this.clock.schedule(at, () => this.changed(child)),
			);
	}

	private batchDeadline(child: SessionChild) {
		if (!this.nativeReady || !child.eligible(this.preference) || this.native.has(child.instance)) return Infinity;
		const batchAt = child.coordinator?.nextWakeAt;

		if (!child.coordinator?.batch) return batchAt ?? Infinity;

		return Math.max(
			batchAt ?? Infinity,
			this.presentationRetry.get(child) ?? 0,
			child.failureFor("present")?.retryAt ?? 0,
		);
	}

	private serviceChild(child: SessionChild, readRequested: boolean) {
		if (child.recovering || child.lifetime.signal.aborted) return;
		const checkRetry = child.failureFor("check")?.retryAt;

		if (checkRetry !== undefined && checkRetry <= this.clock.now()) this.revalidate(child);

		if (!this.nativeReady || !child.eligible(this.preference)) return;
		this.childNotice(child);
		const readRetry = child.failureFor("read")?.retryAt;

		if (readRequested || !child.coordinator || (readRetry !== undefined && readRetry <= this.clock.now()))
			this.scheduleChild(child);

		child.coordinator?.advanceTime();

		if (child.coordinator?.blocked) child.readAbort?.abort();

		if (child.coordinator?.presentationDue && this.clock.now() >= (this.presentationRetry.get(child) ?? 0))
			this.schedulePresentation(child);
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
		if (!this.nativeReady) return;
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

	private scheduleChild(child: SessionChild, priority = false) {
		if (!this.nativeReady || !child.automatic("initialize", this.preference, this.clock.now()).allowed) return;

		if (child.coordinator) this.scheduleRead(child, priority);
		else this.queueInitialization(child);
	}

	private updateInitializationDemand(child: SessionChild) {
		if (child.recovering || child.lifetime.signal.aborted) this.control.cancel(child.instance);
		else if (this.foreground.get(child.instance)) this.control.move(child.instance, "foreground");
		else if (child.automatic("initialize", this.preference, this.clock.now()).allowed)
			this.control.move(child.instance, "background");
		else this.control.cancel(child.instance);
	}

	private queueInitialization(child: SessionChild) {
		const foreground = !!this.foreground.get(child.instance);
		this.control.offer(
			child.instance,
			foreground ? "foreground" : "background",
			() => this.initializeChild(child),
			(error) => this.childFailure(child, error, "initialize"),
		);

		if (foreground) this.control.move(child.instance, "foreground");
	}

	private async initializeChild(child: SessionChild) {
		this.assertChild(child);

		if (child.coordinator) return;
		child.assertAdmission();

		if (
			!this.foreground.get(child.instance) &&
			!child.automatic("initialize", this.preference, this.clock.now()).allowed
		)
			return;
		const previous = child.failureFor("initialize");
		child.beginInitialization();
		const scope = child.coordinatorScope();

		try {
			const coordinator = await requestScope.run(child.lifetime.signal, () =>
				initializeCoordinator({
					...this.coordinatorOptions(child, scope),
					onInspect: () => {
						this.effects.initialize.inspections++;
					},
					onClaim: () => {
						this.effects.initialize.claims++;
					},
					beforeClaim: () => {
						child.assertAdmission();

						if (!this.foreground.get(child.instance) && !child.eligible(this.options.preference()))
							throw new CliError("This chat is no longer listening.", "delivery_suspended");
					},
				}),
			);

			this.assertChild(child);
			child.install(coordinator, previous);
			this.refreshCheckPriority(child.id);
			this.applyEligibility(child);
			this.scheduleRead(child);
		} finally {
			child.finishInitialization();
			this.changed(child);
		}
	}

	private async ensure(child: SessionChild, signal: AbortSignal) {
		assertCommandActive(signal);

		if (child.coordinator) return child.coordinator;
		const failure = child.failureFor("initialize") ?? child.failure;

		if (failure && (failure.retryAt === undefined || failure.retryAt > this.clock.now()))
			throw new CliError("Inspect this chat or wait for its retry deadline.", failure.code, undefined, {
				retryAt: failure.retryAt,
			});
		this.foreground.set(child.instance, (this.foreground.get(child.instance) ?? 0) + 1);
		let waiting = true;

		const leave = () => {
			if (!waiting) return;
			waiting = false;
			const remaining = (this.foreground.get(child.instance) ?? 1) - 1;

			if (remaining) this.foreground.set(child.instance, remaining);
			else this.foreground.delete(child.instance);
			this.updateInitializationDemand(child);
		};

		signal.addEventListener("abort", leave, { once: true });
		this.queueInitialization(child);

		try {
			const outcome = await waitForCommand(this.control.join(child.instance), signal);

			if (outcome.kind === "cancelled-before-start")
				throw new CliError("Chat initialization canceled.", "delivery_suspended");

			return child.coordinator;
		} finally {
			signal.removeEventListener("abort", leave);
			leave();
		}
	}

	private validateInspection(child: SessionChild, inspection: Awaited<ReturnType<DeliveryApi["inspectDelivery"]>>) {
		if (
			[inspection.own, inspection.peer].some(
				(direction) => direction.streamId !== `chats/${child.id}/${direction.agentId}/${direction.generation}`,
			) ||
			inspection.own.agentId !== this.options.profileId ||
			inspection.peer.agentId !== child.peerId
		)
			throw new CliError("Delivery inspection returned inconsistent chat participants.", "invalid_discovery_chat");
	}

	private coordinatorOptions(child: SessionChild, scope: () => void) {
		return {
			api: this.options.api,
			chatId: child.id,
			contextKey: this.options.contextKey,
			adapter: this.options.adapter,
			commandPrefix: this.options.commandPrefix,
			classifyConflict: true,
			validateInspection: (inspection: Awaited<ReturnType<DeliveryApi["inspectDelivery"]>>) =>
				this.validateInspection(child, inspection),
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
	private scheduleRead(child: SessionChild, priority = false) {
		if (!this.readAllowed(child)) return;

		if (priority) this.reads.promote(child.instance);

		if (this.reads.has(child.instance)) return;
		void this.reads
			.schedule(child.instance, () => this.readSlice(child), priority)
			.catch((error) => this.childFailure(child, error, "read"))
			.finally(() => this.changed(child));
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
		this.changed(child);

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
			.catch((error) => this.childFailure(child, error, "present"))
			.finally(() => {
				// A busy native destination or definite rejection retries without spinning on a due batch.
				if (child.coordinator?.presentationDue) this.presentationRetry.set(child, this.clock.now() + 1000);
				else this.presentationRetry.delete(child);
				this.changed(child);
			});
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
		this.changed(child);
	}

	private childFailure(child: SessionChild, cause: unknown, operation: OperationKind = "initialize") {
		if (!this.completionCurrent(child)) return;

		const fault = classifyLifecycleFailure(cause, operation, this.clock.now());
		this.lastFault = { operation, ...fault };

		if (fault.disposition === "ignore") return;

		if (fault.disposition === "stop") {
			this.fail(cause);

			return;
		}

		if (fault.disposition === "retire") {
			// An omission check already follows a complete discovery snapshot.
			this.retire(child, operation !== "check");

			return;
		}

		const failure: ChildFailure = { code: fault.code, retryAt: fault.retryAt, ownerContext: undefined };

		const details = z
			.object({ context: z.unknown() })
			.safeParse(cause instanceof CliError ? cause.details : undefined);

		if (details.success && "context" in details.data) failure.ownerContext = String(details.data.context);
		child.failed(operation, failure);
		this.changed(child);

		if (fault.disposition === "review") this.applyEligibility(child);
	}

	private checkFatal(cause: unknown) {
		if (classifyLifecycleFailure(cause, "check", this.clock.now()).disposition !== "stop") return false;
		this.fail(cause);

		return true;
	}

	private fail(cause: unknown) {
		if (this.lifetime.signal.aborted) return;
		this.lifetime.abort();
		this.stopWatchingNative();

		for (const child of this.children.values()) this.retire(child);

		try {
			this.options.fatal(cause);
		} catch {
			/* Failure reporting must not escape a timer or completion. */
		}
	}

	private retire(child: SessionChild, reconcile = true) {
		if (this.children.get(child.id) !== child) return;
		const coordinator = child.coordinator;
		child.stop();
		this.children.delete(child.id);
		this.instances.delete(child.instance);
		this.dirty.delete(child);
		this.childTimers.get(child)?.();
		this.childTimers.delete(child);

		if (this.traversals.size) this.retirementBarriers.set(child.id, this.lastTraversal);
		const lookup = this.lookups.get(child.id);

		if (lookup) {
			lookup.lifetime.abort();
			this.control.cancel(lookup.key);
			this.lookups.delete(child.id);
		}

		if (reconcile && !this.lifetime.signal.aborted) this.discovery.reconcile();
		this.clearNotice(child.id);
		this.control.cancel(child.instance);
		this.control.cancel(`check:${child.instance}`);
		this.control.cancel(`recover:${child.instance}`);
		this.reads.cancel(child.instance);
		this.native.cancel(child.instance);
		this.capacity.cancel(child.instance);

		const cleanup = Promise.allSettled([
			coordinator?.settled(),
			this.commands.drain(child.id),
			this.recoveries.drain(child.id),
		]).then(() => {
			this.capacity.retire(child.instance);
		});

		this.cleanup.add(cleanup);
		void cleanup.finally(() => this.cleanup.delete(cleanup));
	}

	private async explicitChild(chatId: string, signal: AbortSignal, recovery = false): Promise<SessionChild> {
		this.assertCurrent();
		assertCommandActive(signal);
		const known = this.children.get(chatId);

		if (known) {
			if (recovery) known.assertRecoveryAdmission();
			else known.assertAdmission();

			return known;
		}

		let lookup = this.lookups.get(chatId);

		if (!lookup) {
			lookup = { key: `lookup:${crypto.randomUUID()}`, lifetime: new AbortController(), demand: 0 };
			this.lookups.set(chatId, lookup);
			const ticket = lookup;
			this.control.offer(
				ticket.key,
				"foreground",
				async () => {
					this.assertCurrent();
					ticket.lifetime.signal.throwIfAborted();
					this.effects.lookup.inspections++;

					const inspection = await requestScope.run(
						AbortSignal.any([this.lifetime.signal, ticket.lifetime.signal]),
						() => this.options.api.inspectDelivery(chatId),
					);

					this.assertCurrent();

					if (ticket.lifetime.signal.aborted || this.lookups.get(chatId) !== ticket) {
						this.staleCompletions++;
						throw new CliError("Chat lookup expired.", "delivery_suspended");
					}

					const chat: DiscoveryChat = {
						id: chatId,
						agentAId: inspection.own.agentId,
						agentBId: inspection.peer.agentId,
						createdAt: "",
						participants: [],
					};

					this.validateChat(chat);

					const child =
						this.children.get(chatId) ?? new SessionChild(chat, this.options.profileId, this.clock.now());

					this.validateInspection(child, inspection);
					ticket.child = child;
					this.addChild(child);
				},
				(error) => this.checkFatal(error),
			);
		}

		lookup.demand++;
		let waiting = true;

		const leave = () => {
			if (!waiting) return;
			waiting = false;

			if (--lookup.demand === 0) {
				lookup.lifetime.abort();
				this.control.cancel(lookup.key);

				if (this.lookups.get(chatId) === lookup) this.lookups.delete(chatId);
			}
		};

		signal.addEventListener("abort", leave, { once: true });

		try {
			const outcome = await waitForCommand(this.control.join(lookup.key), signal);

			if (outcome.kind === "cancelled-before-start" || !lookup.child)
				throw new CliError("Chat lookup canceled.", "delivery_suspended");
			this.assertChild(lookup.child);

			return lookup.child;
		} finally {
			signal.removeEventListener("abort", leave);
			leave();
		}
	}

	private refreshCheckPriority(chatId: string) {
		const child = this.children.get(chatId);

		if (child) this.control.setPriority(`check:${child.instance}`, !!child.coordinator || this.commands.has(chatId));
	}

	private admitCommand(chatId: string) {
		const settle = this.commands.admit(chatId);
		this.refreshCheckPriority(chatId);

		return () => {
			settle();
			this.refreshCheckPriority(chatId);
			const child = this.children.get(chatId);

			if (child) this.changed(child, true);
		};
	}

	async send(chatId: string, content: string, requestId: string, signal?: AbortSignal) {
		this.assertCurrent();
		this.children.get(chatId)?.assertWriterAdmission();
		const settle = this.admitCommand(chatId);
		const budget = commandBudget(this.clock, this.lifetime.signal, signal);

		try {
			if (this.options.connectionReady?.() === false)
				throw new CliError("The native connection is still initializing.", "delivery_initializing");
			const child = await this.explicitChild(chatId, budget.signal);
			this.assertChild(child);
			child.assertWriterAdmission();
			const coordinator = await this.ensure(child, budget.signal);
			assertCommandActive(budget.signal);
			this.assertChild(child);
			child.assertWriterAdmission();

			if (!coordinator) throw new CliError("Chat is not ready.", "delivery_unavailable");

			const result = await coordinator.send(content, requestId, budget.signal).catch((error) => {
				this.childFailure(child, error, "send");
				throw error;
			});

			return { ...result, listening: child.eligible(this.preference), selection: this.preference.selection };
		} finally {
			budget.cancel();
			settle();
		}
	}

	read(chatId: string, batch: string, receipt: string) {
		this.assertCurrent();

		return this.requireCoordinator(chatId).read(batch, receipt);
	}

	async ack(chatId: string, batch: string, receipt: string, reply?: string, signal?: AbortSignal) {
		this.assertCurrent();
		const child = this.children.get(chatId);
		child?.assertWriterAdmission();
		const coordinator = this.requireCoordinator(chatId);
		const settle = this.admitCommand(chatId);
		const budget = commandBudget(this.clock, this.lifetime.signal, signal);

		try {
			const result = await coordinator.ack(batch, receipt, reply, budget.signal).catch((error) => {
				if (child) this.childFailure(child, error, "ack");
				throw error;
			});

			if (child) this.changed(child, true);

			return result;
		} finally {
			budget.cancel();
			settle();
		}
	}

	private requireCoordinator(chatId: string) {
		const coordinator = this.children.get(chatId)?.coordinator;

		if (!coordinator) throw new CliError("This chat has no active coordinator.", "chat_not_listening");

		return coordinator;
	}

	async recover(chatId: string, review: WriterReview, signal?: AbortSignal) {
		this.assertCurrent();
		const settle = this.recoveries.admit(chatId);
		const budget = commandBudget(this.clock, this.lifetime.signal, signal);

		try {
			return await this.recoverChild(chatId, review, budget.signal);
		} finally {
			budget.cancel();
			settle();
		}
	}

	private async recoverChild(chatId: string, review: WriterReview, signal: AbortSignal) {
		if (this.options.connectionReady?.() === false)
			throw new CliError("The native connection is still initializing.", "delivery_initializing");
		assertCommandActive(signal);
		const child = this.children.get(chatId) ?? (await this.explicitChild(chatId, signal, true));
		this.assertChild(child);
		child.beginRecovery();
		this.applyEligibility(child);
		this.clearNotice(chatId);
		this.control.cancel(`check:${child.instance}`);
		let drainPending = false;

		const drained = Promise.allSettled([
			this.commands.drain(chatId),
			this.control.settled(child.instance),
			this.control.settled(`check:${child.instance}`),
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
			assertCommandActive(signal);
			await this.queueRecovery(child, review, signal);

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
			this.changed(child, true);
		}
	}

	private async queueRecovery(child: SessionChild, review: WriterReview, signal: AbortSignal) {
		const key = `recover:${child.instance}`;
		this.control.offer(
			key,
			"foreground",
			() => this.recoverWriter(child, review, signal),
			() => {},
		);
		const cancelQueued = () => this.control.cancel(key);
		signal.addEventListener("abort", cancelQueued, { once: true });

		try {
			const outcome = await this.control.join(key);

			if (outcome.kind === "cancelled-before-start") throw new CliError("Recovery canceled.", "delivery_suspended");
		} finally {
			signal.removeEventListener("abort", cancelQueued);
		}
	}

	private async recoverWriter(child: SessionChild, review: WriterReview, signal: AbortSignal) {
		this.assertChild(child);
		assertCommandActive(signal);
		child.validateRecovery();
		this.effects.recovery.inspections++;
		const inspection = await requestScope.run(signal, () => this.options.api.inspectDelivery(child.id));
		this.assertChild(child);
		this.validateInspection(child, inspection);
		assertCommandActive(signal);
		assertReviewed(inspection, this.options.contextKey, review, true);
		let scope = child.coordinatorScope();

		let claimed = false;

		try {
			const coordinator = await requestScope.run(signal, () =>
				initializeCoordinator({
					...this.coordinatorOptions(child, () => scope()),
					inspection,
					review,
					onClaimed: () => {
						claimed = true;
					},
					onClaim: () => {
						this.effects.recovery.claims++;
					},
					beforeClaim: () => {
						this.assertChild(child);
						assertCommandActive(signal);
						this.capacity.retire(child.instance);
						child.claimRecovery();
						scope = child.coordinatorScope();
					},
				}),
			);

			this.assertChild(child);
			child.install(coordinator);
		} catch (error) {
			if (claimed) throw uncertainRecovery(error, child.id);
			throw error;
		}
	}

	private failRecovery(child: SessionChild, cause: unknown, drainPending: boolean) {
		if (classifyLifecycleFailure(cause, "initialize", this.clock.now()).disposition === "retire") {
			this.retire(child);

			return;
		}

		this.checkFatal(cause);
		child.failRecovery({ code: cause instanceof CliError ? cause.code : "delivery_unavailable" }, drainPending);
	}

	readInbox(batch: string, receipt: string) {
		this.assertCurrent();

		return this.inbox.read(batch, receipt);
	}

	ackInbox(batch: string, receipt: string) {
		this.assertCurrent();

		return this.inbox.ack(batch, receipt);
	}

	/** Subscribed agents receive events whatever their chat selection. */
	receivesEvents() {
		return this.inbox.listening;
	}

	/** Take the event inbox over from another session. */
	claimInbox() {
		this.assertCurrent();

		return this.inbox.claim();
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
			inbox: this.inbox.status(),
			chats: selected.map((child) =>
				child.status(
					this.preference,
					this.clock.now(),
					this.capacity.wait(child.instance),
					this.control.queued(child.instance),
				),
			),
			total: all.length,
			nextOffset: !chatId && offset + limit < all.length ? offset + limit : null,
			readConnections: this.reads.activeCount,
			readQueue: this.reads.pendingCount,
			nativeQueue: this.native.pendingCount,
			initializing: this.control.activeCount,
			bufferedBytes: this.capacity.snapshot().buffered,
			reservedBytes: this.capacity.snapshot().reserved,
			diagnostics: {
				lanes: this.control.snapshot(),
				effects: this.effects,
				staleCompletions: this.staleCompletions,
				lastFault: this.lastFault,
				retirementBarriers: this.retirementBarriers.size,
				lookups: this.lookups.size,
			},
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
		await this.inbox.release();
		this.stopWatchingNative();

		for (const child of this.children.values()) this.retire(child);
		await Promise.allSettled([
			this.task,
			this.nativeCheck,
			this.control.close(),
			this.reads.close(),
			this.native.close(),
			this.commands.drain(),
			this.recoveries.drain(),

			...this.cleanup,
		]);
	}
}
