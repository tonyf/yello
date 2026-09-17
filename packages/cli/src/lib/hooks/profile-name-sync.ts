import { isTransientError } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import { requestDelay, requestScope } from "@/lib/request";
import type { AgentRuntime } from "@/lib/runtime";
import { recoveryBackoff } from "./recovery-backoff";

export interface NativeProfileSource {
	readonly threadName: string | undefined;
	onNameChange(changed: (name: string | undefined) => void): () => void;
}

/** A session-created profile follows its native title. Descriptions are owned by summary updates. */
export class ProfileNameSync {
	private readonly lifetime = new AbortController();
	private unwatch?: () => void;
	private desired?: string;
	private written: string;
	private rejected?: string;
	private pending?: Promise<void>;
	private code?: string;
	constructor(
		private readonly source: NativeProfileSource,
		private readonly runtime: Pick<AgentRuntime, "agent" | "api" | "assertCurrent">,
		private readonly assertCurrent: () => void,
		private readonly retryDelay = recoveryBackoff,
	) {
		this.written = runtime.agent.name;
	}

	start() {
		if (this.lifetime.signal.aborted || this.unwatch || this.runtime.agent.kind !== "ephemeral") return;
		this.unwatch = this.source.onNameChange(this.changed);
		this.changed(this.source.threadName);
	}
	private changed = (name: string | undefined) => {
		// AgentSelfUpdateBody limits display names to 100 characters; native titles may be longer.
		this.desired = name?.trim().slice(0, 100) || undefined;
		this.schedule();
	};
	private needsUpdate() {
		return this.desired !== undefined && this.desired !== this.written && this.desired !== this.rejected;
	}
	private schedule() {
		if (this.pending || this.lifetime.signal.aborted || !this.needsUpdate()) return;
		this.pending = requestScope
			.run(this.lifetime.signal, () => this.flush())
			.catch((error) => {
				if (this.lifetime.signal.aborted) return;
				this.code = error instanceof CliError ? error.code : "profile_sync_failed";
				this.rejected = this.desired;
			})
			.finally(() => {
				this.pending = undefined;
				this.schedule();
			});
	}
	private async flush() {
		let attempt = 0;

		while (this.needsUpdate()) {
			const name = this.desired;

			if (name === undefined) return;
			this.lifetime.signal.throwIfAborted();
			this.assertCurrent();
			this.runtime.assertCurrent();

			try {
				await this.write(name);
				attempt = 0;
			} catch (error) {
				await this.recover(error, name, ++attempt);
			}
		}
	}
	private async write(name: string) {
		const profile = await this.runtime.api.self();
		this.lifetime.signal.throwIfAborted();
		this.assertCurrent();
		this.runtime.assertCurrent();

		// Promotion to a persistent role can happen while this native session remains open.
		if (profile.kind !== "ephemeral") {
			this.unwatch?.();
			this.unwatch = undefined;
			this.desired = undefined;
			this.code = undefined;

			return;
		}

		if (name !== this.desired) return;

		if (profile.name !== name) await this.runtime.api.updateSelf({ name });
		this.written = name;
		this.code = undefined;
		this.rejected = undefined;
	}
	// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Caught failures are classified before retrying the idempotent name update.
	private async recover(error: unknown, name: string, attempt: number) {
		this.lifetime.signal.throwIfAborted();
		this.code = error instanceof CliError ? error.code : "profile_sync_failed";

		if (!isTransientError(error) && this.code !== "request_timeout") {
			this.rejected = name;

			return;
		}

		const retryAfter = error instanceof CliError ? error.retryAfterSeconds : undefined;

		const delay = Math.max(
			this.retryDelay(attempt),
			retryAfter !== undefined && Number.isFinite(retryAfter) ? Math.max(0, retryAfter * 1000) : 0,
		);

		await requestDelay(delay, this.lifetime.signal);
	}
	status() {
		if (this.code) return { state: this.rejected === this.desired ? "needs_action" : "retrying", code: this.code };

		return { state: this.pending ? "updating" : "idle", code: this.code };
	}
	async close() {
		this.unwatch?.();
		this.unwatch = undefined;
		this.lifetime.abort();
		await this.pending;
	}
}
