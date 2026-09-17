import { existsSync, mkdirSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { z } from "zod";
import { FileAgentStorage } from "@/lib/agent-storage";
import { codexEndpointArgs, codexPushAdapter, requireCodexEndpoint } from "@/lib/delivery/codex-host";
import { classifyLifecycleFailure } from "@/lib/delivery/errors";
import { currentCliArguments, assertNativeDeliveryPlatform } from "@/lib/delivery/runner";
import { CliError } from "@/lib/json-output";
import { childEnvironment } from "@/lib/paths";
import { acquireProcessLease } from "@/lib/process-lease";
import { requestDelay, requestScope } from "@/lib/request";
import type { NativeAttachment } from "./attachment";
import { attachSelectedSession } from "./attachment-service";
import { removeSupervisor, supervisorPath, writeSupervisor, type SupervisorState } from "./codex-supervisor-state";
import type { ConnectorOptions } from "./connector";
import { recoveryBackoff } from "./recovery-backoff";
import { readRegistration, type NativeRegistration } from "./registration";

type Options = Extract<ConnectorOptions, { via: "codex" }>;

const RECOVERY_WINDOW_MS = 5 * 60_000;

/** Bound recovery by elapsed time, including host probes, rather than a jitter-dependent retry count. */
export function codexRecoveryDelay(attempt: number, elapsedMs: number) {
	const remaining = RECOVERY_WINDOW_MS - elapsedMs;

	return remaining > 0 ? Math.min(recoveryBackoff(attempt), remaining) : undefined;
}

/** Supervises only a worker it launches; never starts the host or loads a thread. */
export async function superviseCodex(options: Options) {
	assertNativeDeliveryPlatform();
	requireCodexEndpoint(options);

	if (
		!isAbsolute(options.registration) ||
		[options.nativeSocket, options.desktopSocket].some((path) => path !== undefined && !isAbsolute(path))
	)
		throw new CliError("Use absolute native connection paths.", "invalid_arguments");
	mkdirSync(dirname(options.registration), { recursive: true, mode: 0o700 });

	const release = acquireProcessLease(
		`${supervisorPath(options.registration)}.lock`,
		new CliError("This Codex thread already has a supervisor.", "native_supervisor_in_use"),
	);

	const supervisor = new CodexSupervisor(options);

	try {
		await supervisor.run();
	} finally {
		release();
	}
}

class CodexSupervisor {
	private readonly storage = new FileAgentStorage();
	private readonly lifetime = new AbortController();
	private readonly stop = () => this.lifetime.abort();
	private readonly health: SupervisorState;
	private recoveryStarted?: number;
	constructor(private readonly options: Options) {
		this.health = {
			version: 1,
			pid: process.pid,
			contextKey: options.contextKey,
			serverUrl: options.serverUrl,
			nativeSocket: options.nativeSocket,
			desktopSocket: options.desktopSocket,
			state: "connecting",
			attempt: 0,
		};
	}
	private report(state: SupervisorState["state"], code?: string, retryAt?: number) {
		Object.assign(this.health, { state, code, retryAt });
		writeSupervisor(this.options.registration, this.health);
	}
	async run() {
		process.once("SIGTERM", this.stop);
		process.once("SIGINT", this.stop);

		try {
			await this.supervise();
		} catch (cause) {
			if (!this.lifetime.signal.aborted) {
				this.report("needs_action", cause instanceof CliError ? cause.code : "native_connection_failed");

				return;
			}
		} finally {
			process.off("SIGTERM", this.stop);
			process.off("SIGINT", this.stop);

			if (this.health.state !== "needs_action") removeSupervisor(this.options.registration);
		}
	}
	private async supervise() {
		let previous: NativeAttachment | undefined;

		for (;;) {
			this.lifetime.signal.throwIfAborted();

			if (previous) await this.checkHost(previous);
			const started = performance.now();
			const code = await this.worker(previous);

			if (this.lifetime.signal.aborted || code === 0) return;
			previous = this.storage.getNativeAttachment(this.options.contextKey) ?? undefined;

			if (!previous) throw new CliError("Resume this session to finish native setup.", "native_binding_mismatch");
			this.assertSelected(previous);

			if (performance.now() - started >= 60000) {
				this.health.attempt = 0;
				this.recoveryStarted = undefined;
			}

			await this.backoff("native_connection_failed");
		}
	}
	private async backoff(code: string) {
		const now = performance.now();
		this.recoveryStarted ??= now;
		this.health.attempt++;
		const delay = codexRecoveryDelay(this.health.attempt, now - this.recoveryStarted);

		if (delay === undefined)
			throw new CliError(
				"The Codex connector could not recover within five minutes. Resume after resolving the failure.",
				code,
			);
		this.report("retrying", code, Date.now() + delay);
		await requestDelay(delay, this.lifetime.signal);
	}

	private assertSelected(previous: NativeAttachment, generation = previous.connection.generation) {
		if (
			previous.contextKey !== this.options.contextKey ||
			previous.serverUrl !== this.options.serverUrl ||
			previous.connection.registration !== this.options.registration
		)
			throw new CliError("Native destination changed.", "native_binding_mismatch");
		this.storage.assertSelectionCurrent(
			{ kind: "agent-session", key: `identity:${previous.identity.handle}`, source: "hook" },
			previous.serverUrl,
			previous.identity,
			{ key: previous.contextKey, revision: previous.assignmentRevision },
		);
		const saved = this.storage.getNativeAttachment(previous.contextKey);

		if (
			saved?.assignmentRevision !== previous.assignmentRevision ||
			saved.connection.registration !== this.options.registration ||
			![previous.connection.generation, generation].includes(saved.connection.generation)
		)
			throw new CliError("Native attachment changed during recovery.", "native_binding_mismatch");
	}
	private async checkHost(previous: NativeAttachment) {
		const socket = this.options.nativeSocket ?? this.options.desktopSocket;

		if (socket === undefined) return;

		for (;;) {
			this.lifetime.signal.throwIfAborted();
			this.assertSelected(previous);

			if (!existsSync(socket)) {
				await this.backoff(this.options.desktopSocket ? "codex_unavailable" : "codex_daemon_required");
				continue;
			}

			const retryCode = await this.probeHost(previous);

			if (retryCode === undefined) return;

			await this.backoff(retryCode);
		}
	}
	private async probeHost(previous: NativeAttachment) {
		const adapter = codexPushAdapter(this.options.contextKey.slice(6), this.options);

		if (!adapter) return;

		try {
			await adapter.attach({ signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(5000)]) });
			this.assertSelected(previous);
		} catch (cause) {
			// Unloaded, archived, or missing threads must never be loaded by recovery.
			if (cause instanceof CliError && cause.code === "codex_thread_unavailable") throw cause;
			const failure = classifyLifecycleFailure(cause, "initialize", Date.now());

			if (failure.disposition !== "retry" || failure.evidence !== "read-only") throw cause;

			return failure.code;
		} finally {
			await adapter.close();
		}
	}

	private async worker(previous?: NativeAttachment) {
		this.report("connecting");

		const child = Bun.spawn(
			[
				...currentCliArguments(),
				"hooks",
				"connect",
				"--supervisor-pid",
				String(process.pid),
				"--context",
				this.options.contextKey.slice(6),
				...codexEndpointArgs(this.options),
				"--registration",
				this.options.registration,
			],
			{
				stdin: "ignore",
				stdout: "pipe",
				stderr: "ignore",
				env: { ...childEnvironment(), YELLO_SERVER_URL: this.options.serverUrl },
			},
		);

		this.health.workerPid = child.pid;
		this.report("connecting");
		const ended = new AbortController();

		const failureOutput = (async () => {
			let output = "";

			for await (const chunk of child.stdout) {
				if (output.length <= 8192) output += new TextDecoder().decode(chunk);
			}

			return output.length <= 8192 ? output : "";
		})().catch(() => "");

		const exited = child.exited.finally(() => ended.abort());

		const workerExit = async () => {
			const code = await exited;

			if (code === 76) {
				const failure = z
					.object({ code: z.string().min(1).max(128) })
					.safeParse(JSON.parse((await failureOutput) || "null"));

				throw new CliError(
					"The Codex connector stopped after a terminal failure.",
					failure.success ? failure.data.code : "native_connection_failed",
				);
			}

			return code;
		};

		const signal = AbortSignal.any([ended.signal, this.lifetime.signal]);
		let killTimer: ReturnType<typeof setTimeout> | undefined;

		const stopChild = () => {
			child.kill("SIGTERM");
			killTimer ??= setTimeout(() => child.kill("SIGKILL"), 5000);
		};

		this.lifetime.signal.addEventListener("abort", stopChild, { once: true });

		try {
			const registration = await this.waitRegistration(child.pid, signal);

			if (previous) await this.reattach(previous, registration, signal);
			this.report("running");

			return await workerExit();
		} catch (cause) {
			if (ended.signal.aborted) return await workerExit();
			throw cause;
		} finally {
			this.lifetime.signal.removeEventListener("abort", stopChild);
			stopChild();
			await exited;
			clearTimeout(killTimer);
		}
	}
	private async waitRegistration(pid: number, signal: AbortSignal) {
		const deadline = Date.now() + 15000;

		while (Date.now() < deadline) {
			signal.throwIfAborted();

			if (existsSync(this.options.registration)) {
				const registration = readRegistration(this.options.registration);

				if (registration.connectorPid === pid) return registration;
			}

			await requestDelay(25, signal);
		}

		throw new CliError("Codex connector startup timed out.", "native_connection_failed");
	}
	private async reattach(previous: NativeAttachment, registration: NativeRegistration, signal: AbortSignal) {
		let attempt = 0;

		for (;;) {
			signal.throwIfAborted();
			this.assertSelected(previous, registration.generation);

			try {
				const timeout = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
				await requestScope.run(timeout, () =>
					attachSelectedSession(
						{ harness: "codex", key: previous.contextKey, sessionId: previous.contextKey.slice(6) },
						this.options.nativeSocket,
						timeout,
						{
							question: "defer",
							expectedAssignmentRevision: previous.assignmentRevision,
							connection: { path: this.options.registration, registration, owned: false },
						},
					),
				);

				return;
			} catch (cause) {
				signal.throwIfAborted();
				this.assertSelected(previous, registration.generation);
				const failure = classifyLifecycleFailure(cause, "initialize", Date.now());

				if (failure.disposition !== "retry" || failure.evidence !== "read-only") throw cause;
				const delay = recoveryBackoff(++attempt);
				this.report("retrying", failure.code, Date.now() + delay);
				await requestDelay(delay, signal);
			}
		}
	}
}
