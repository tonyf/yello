import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { Transport } from "@modelcontextprotocol/server";
import { FileAgentStorage } from "@/lib/agent-storage";
import { ClaudeAdapter } from "@/lib/delivery/claude";
import {
	codexPushAdapter,
	isCodexPushAdapter,
	requireCodexEndpoint,
	type CodexPushAdapter,
} from "@/lib/delivery/codex-host";
import type { DeliveryFailure } from "@/lib/delivery/errors";
import { PiAdapter } from "@/lib/delivery/pi";
import { assertNativeDeliveryPlatform } from "@/lib/delivery/runner";
import { DeliveryStream } from "@/lib/delivery/stream";
import { CliError } from "@/lib/json-output";
import type { ToolBinding } from "@/lib/mcp/binding";
import { AgentTools } from "@/lib/mcp/tools";
import { requestScope } from "@/lib/request";
import { resolveSessionContext } from "@/lib/session-context";
import { expireArchivedAgent } from "./archive-agent";
import type { NativeAttachment } from "./attachment";
import { attachSelectedSession } from "./attachment-service";
import { refreshBinding } from "./binding-observation";
import { prepareCodexStartup } from "./codex-startup";
import { ConnectorBinding, connectorHandler } from "./connector-binding";
import { ConnectorDelivery } from "./connector-delivery";
import { monitorFileChanges } from "./file-change-monitor";
import { claimNativeContext } from "./native-owner";
import { claudeHostRecordPath, readClaudeHostRecord } from "./native-paths";
import { piStartupContext } from "./output";
import { type NativeRegistration, readRegistration } from "./registration";
import { claimRegistration, drainedMarker, rotatedAuthority, updateRegistration } from "./registration-file";
import { sessionStartup } from "./startup";

export type ConnectorOptions =
	| { via: "claude"; serverUrl: string; registration: string; hostPid: number }
	| { via: "pi"; serverUrl: string; registration: string; hostPid: number; contextKey: string; cwd: string }
	| {
			via: "codex";
			serverUrl: string;
			registration: string;
			contextKey: string;
			/** Codex delivery requires one native endpoint. */
			nativeSocket?: string;
			desktopSocket?: string;
			supervisorPid?: number;
	  };

function privateDirectory(path: string) {
	mkdirSync(path, { recursive: true, mode: 0o700 });
	const stat = lstatSync(path);

	if (
		!stat.isDirectory() ||
		stat.isSymbolicLink() ||
		(stat.mode & 0o077) !== 0 ||
		(process.getuid && stat.uid !== process.getuid())
	)
		throw new CliError("Use a private directory for native connection registration.", "native_registration_invalid");
}

export async function runConnector(options: ConnectorOptions, transport?: Transport) {
	assertNativeDeliveryPlatform();

	if (options.via === "codex") requireCodexEndpoint(options);

	return new NativeConnector(options).run(transport);
}

class NativeConnector {
	private closed = false;
	private outcome: { kind: "closed" | "retry" } | { kind: "failed"; code: string } = { kind: "closed" };
	private everBound = false;
	private registered = false;
	private finish: () => void = () => {};
	private readonly stopped = new Promise<void>((resolve) => {
		this.finish = resolve;
	});
	private readonly adapter: CodexPushAdapter | ClaudeAdapter | PiAdapter;
	private readonly stream?: DeliveryStream;
	private unwatchStream?: () => void;
	private readonly registration: NativeRegistration;
	private readonly binding: ConnectorBinding;
	private readonly delivery: ConnectorDelivery;
	private readonly socketDirectory: string;
	private server?: Bun.Server<undefined>;
	private releaseRegistration?: () => void;
	private releaseContext?: () => void;
	private codex?: Awaited<ReturnType<typeof prepareCodexStartup>>;
	private unwatch?: () => void;
	private unboundTimer?: ReturnType<typeof setTimeout>;
	private sessionEndTimer?: ReturnType<typeof setTimeout>;
	private selfBindTimer?: ReturnType<typeof setTimeout>;
	private supervisorMonitor?: ReturnType<typeof setInterval>;
	private readonly lifetime = new AbortController();
	private archiveRevocation?: Promise<void>;
	private readonly stateFile: string;
	private readonly operationReader = crypto.randomUUID();
	private readonly tools = new AgentTools(() => this.toolBinding());
	private readonly unboundDeadline = Date.now() + 60000;

	constructor(private readonly options: ConnectorOptions) {
		if (!isAbsolute(options.registration))
			throw new CliError("Use an absolute registration path.", "invalid_arguments");
		privateDirectory(dirname(options.registration));
		// macOS Unix socket paths have a much smaller limit than configuration paths.
		this.socketDirectory = mkdtempSync(
			join(process.platform === "darwin" ? "/tmp" : tmpdir(), "yello-native-socket-"),
		);
		this.registration = {
			version: 2,
			connectorPid: process.pid,
			via: options.via,
			contextKey: options.via === "claude" ? null : options.contextKey,
			hostPid: options.via === "codex" ? undefined : options.hostPid,
			serverUrl: options.serverUrl,
			socket: join(this.socketDirectory, "control.sock"),
			nativeSocket: options.via === "codex" ? options.nativeSocket : undefined,
			desktopSocket: options.via === "codex" ? options.desktopSocket : undefined,
			...rotatedAuthority(),
		};

		// Claude Code's Monitor tool subscribes to this loopback stream; the channel stays as the fallback path.
		if (options.via === "claude") this.stream = new DeliveryStream(() => this.delivery.streamContext());
		this.adapter =
			options.via === "codex"
				? codexPushAdapter(options.contextKey.slice(6), options, this.threadEnded, this.disconnected)
				: options.via === "pi"
					? new PiAdapter(options.contextKey, this.stop, process.stdin, process.stdout, this.tools)
					: new ClaudeAdapter(
							{
								read: (input) => this.delivery.nativeRequest("read", input),
								acknowledge: (input, signal) => this.delivery.nativeRequest("ack", input, signal),
								closed: this.stop,
							},
							this.stream,
							this.tools,
						);
		const storage = new FileAgentStorage();
		this.stateFile = storage.file;
		this.binding = new ConnectorBinding(storage, this.registration, options.registration);
		this.delivery = new ConnectorDelivery(
			storage,
			this.registration,
			this.binding,
			this.adapter,
			() => !this.closed && (!isCodexPushAdapter(this.adapter) || this.codex?.ready() === true),
			this.stream,
		);
	}
	private toolBinding(): ToolBinding {
		const contextKey = this.binding.contextKey;
		const generation = this.registration.generation;

		if (!contextKey || !this.binding.selected)
			throw new CliError(
				"Yello is waiting for the host session hook. Resume this session before using tools.",
				"mcp_context_required",
			);

		const variable =
			this.options.via === "claude"
				? "CLAUDE_CODE_SESSION_ID"
				: this.options.via === "pi"
					? "PI_SESSION_ID"
					: "CODEX_THREAD_ID";

		const context = resolveSessionContext(undefined, { [variable]: contextKey.slice(contextKey.indexOf(":") + 1) });

		const assertCurrent = () => {
			if (this.closed || this.binding.contextKey !== contextKey || this.registration.generation !== generation)
				throw new CliError(
					"The host session changed during the tool call. Retry from the current session.",
					"native_binding_mismatch",
				);
			this.binding.assertCurrent();
		};

		assertCurrent();

		return { context, assertCurrent, operationReader: this.operationReader };
	}
	private disconnected = (failure: DeliveryFailure) => {
		this.outcome = failure.disposition === "retry" ? { kind: "retry" } : { kind: "failed", code: failure.code };
		this.stop();
	};
	private threadEnded = (reason: "thread/archived" | "thread/closed") => {
		if (reason === "thread/archived" && this.options.via === "codex" && !this.archiveRevocation) {
			this.archiveRevocation = expireArchivedAgent(this.options.contextKey)
				.then((result) => {
					if (result && result.status !== "confirmed")
						this.outcome = { kind: "failed", code: "agent_revocation_unconfirmed" };
				})
				.catch(() => {
					this.outcome = { kind: "failed", code: "agent_revocation_unconfirmed" };
				});
		}

		this.stop();
	};
	private stop = () => {
		this.closed = true;
		this.tools.close();
		this.lifetime.abort();
		clearTimeout(this.selfBindTimer);
		clearTimeout(this.sessionEndTimer);
		void this.delivery?.close().catch(() => {});
		this.finish();
	};
	/**
	 * Claude keeps one channel across /clear and interactive /resume. The ended
	 * session's authority rotates before this returns its drain, so the next bind,
	 * even for the same session, attaches under a new generation, and no stream
	 * reconnect under the old identity can reactivate the expiring runtime.
	 */
	private release = async () => {
		const drained = this.delivery.reset();
		this.stream?.reset();
		this.binding.clear();
		this.releaseContext?.();
		this.releaseContext = undefined;
		const ended = this.registration.generation;
		updateRegistration(this.options.registration, this.registration, { contextKey: null, ...rotatedAuthority() });
		await drained;
		// Only now can nothing signed under the ended identity still be in flight.
		writeFileSync(drainedMarker(this.options.registration, ended), "", { mode: 0o600 });
	};
	private sessionEnd = () => {
		if (this.options.via === "claude") return this.release();

		if (this.options.via !== "codex") return this.stop();
		// Codex also emits SessionEnd after inactivity. Give a simultaneous archive
		// operation time to publish its explicit notification before disconnecting.
		this.sessionEndTimer ??= setTimeout(this.stop, 5000);
	};
	private refresh = () => {
		if (this.closed) return;
		refreshBinding({
			owned: () =>
				!this.registered || readRegistration(this.options.registration).generation === this.registration.generation,
			observe: () => this.binding.observe(),
			invalidate: (error) => {
				this.delivery.invalidate(error);
				// A socket armed under the previous identity must not receive the next identity's batches.
				this.stream?.revoke();
			},
			clear: () => this.binding.clear(),
			rotate: () => {
				if (this.registered) updateRegistration(this.options.registration, this.registration, rotatedAuthority());
			},
			stop: this.stop,
		});

		if (!this.closed) this.delivery.refresh();
	};
	private bind = (record: NativeAttachment | undefined) => {
		if (!record) throw new CliError("Native connector binding does not match.", "native_binding_mismatch");
		this.binding.assertCandidate(record);

		if (this.registration.contextKey === null) {
			// A Claude channel learns its session from the first hook or CLI attachment.
			this.releaseContext = claimNativeContext(record.contextKey);
			updateRegistration(this.options.registration, this.registration, { contextKey: record.contextKey });
		} else if (this.registration.contextKey !== record.contextKey) {
			// /clear and interactive resume move a Claude process to another conversation. Old authority
			// is revoked before the new session can bind, so the caller retries with the rotated copy.
			const release = claimNativeContext(record.contextKey);
			this.delivery.reset();
			this.stream?.reset();
			this.binding.clear();
			this.releaseContext?.();
			this.releaseContext = release;
			updateRegistration(this.options.registration, this.registration, {
				contextKey: record.contextKey,
				...rotatedAuthority(),
			});
			throw new CliError("The native connector moved to this session. Retry the binding.", "native_binding_rotated");
		}

		this.binding.publish(record);
		clearTimeout(this.sessionEndTimer);
		this.sessionEndTimer = undefined;
		this.everBound = true;
		this.delivery.bind(record);
	};
	private handler() {
		return connectorHandler(this.registration, this.binding, {
			closed: () => this.closed,
			initialized: () =>
				isCodexPushAdapter(this.adapter)
					? Promise.resolve(this.codex?.ready() === true && !this.closed)
					: this.adapter.ready(),
			refresh: this.refresh,
			stop: this.stop,
			sessionEnd: this.sessionEnd,
			bind: this.bind,
			request: (action, payload, identity, signal) => this.delivery.request(action, payload, identity, signal),
			deliveryState: () => this.delivery.state(),
			stream: () => (this.stream?.listening ? this.stream.status() : undefined),
		});
	}
	/** Claude Code reconnects a plugin server without rerunning hooks; the hook's host record fills that gap. */
	private async selfBind(signal: AbortSignal) {
		if (this.options.via !== "claude" || this.closed || this.everBound) return;
		const record = readClaudeHostRecord(claudeHostRecordPath(this.options.hostPid));

		// The spawn-time session ID is documented; it only differs from the record when the record is stale.
		if (!record || record.contextKey !== `claude:${process.env.CLAUDE_CODE_SESSION_ID}`) return;
		await attachSelectedSession(
			{ harness: "claude", key: record.contextKey, sessionId: record.contextKey.slice(7) },
			undefined,
			signal,
			{
				question: "defer",
				connection: { path: this.options.registration, registration: this.registration, owned: false },
			},
		);
	}
	private async trySelfBind(attempt = 0) {
		if (this.closed || this.everBound) return;
		const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(15000)]);

		try {
			await requestScope.run(signal, () => this.selfBind(signal));
		} catch {
			if (this.closed || this.everBound) return;

			if (attempt >= 4) {
				process.stderr.write(
					"Yello: channel attachment failed after retries. Resume this Claude session to retry its saved identity.\n",
				);

				return;
			}

			this.selfBindTimer = setTimeout(
				() => {
					void this.trySelfBind(attempt + 1);
				},
				Math.min(1000 * 2 ** attempt, 5000),
			);
		}
	}

	/** The channel and tools stay available when a sandbox refuses a loopback listener. */
	private startStream() {
		if (!this.stream) return;

		try {
			this.stream.listen();
			this.unwatchStream = this.stream.onAttachmentChange(() => {
				if (this.stream?.attached) this.delivery.streamAttached();
			});
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			process.stderr.write(`Yello: the Monitor stream is unavailable in this session (${reason}).\n`);
		}
	}

	private async startPi() {
		if (!(this.adapter instanceof PiAdapter) || this.options.via !== "pi") return;
		this.adapter.attach();
		const { contextKey, cwd } = this.options;
		const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(30000)]);
		const context = { harness: "pi" as const, key: contextKey, sessionId: contextKey.slice(3) };
		const result = await requestScope.run(signal, () => sessionStartup(context, "pi", undefined, signal, cwd));

		if (!this.closed) await this.adapter.context(piStartupContext(result), result.state);
	}

	async run(transport?: Transport) {
		try {
			if (this.options.via === "codex" && this.options.supervisorPid !== undefined) {
				const expectedParent = this.options.supervisorPid;

				if (process.ppid !== expectedParent)
					throw new CliError("Codex supervisor does not own this worker.", "native_binding_mismatch");
				this.supervisorMonitor = setInterval(() => {
					if (process.ppid !== expectedParent) this.stop();
				}, 1000);
			}

			if (this.options.via !== "claude") this.releaseContext = claimNativeContext(this.options.contextKey);
			this.unwatch = monitorFileChanges([this.options.registration, this.stateFile], this.refresh);
			this.unboundTimer = setTimeout(
				() => {
					if (this.options.via === "codex" && !this.everBound && !this.binding.selected) {
						if (this.options.supervisorPid !== undefined) this.outcome = { kind: "retry" };
						this.stop();
					}
				},
				Math.max(0, this.unboundDeadline - Date.now()),
			);
			process.once("SIGTERM", this.stop);
			process.once("SIGINT", this.stop);

			if (isCodexPushAdapter(this.adapter))
				this.codex = await prepareCodexStartup(this.adapter, this.stop, () => this.delivery.connectionChanged());
			this.server = Bun.serve({
				unix: this.registration.socket,
				maxRequestBodySize: 1048576,
				fetch: this.handler(),
			});
			chmodSync(this.registration.socket, 0o600);
			this.startStream();

			if (this.closed)
				throw new CliError("Native connection closed before registration.", "native_connection_failed");
			this.releaseRegistration = await claimRegistration(this.options.registration, this.registration);
			this.registered = true;

			await this.startPi();

			if (this.adapter instanceof ClaudeAdapter) {
				void this.trySelfBind();
				const { StdioServerTransport } = await import("@modelcontextprotocol/server/stdio");
				await this.adapter.attach(transport ?? new StdioServerTransport());
			}

			await this.stopped;
			await this.archiveRevocation;

			return this.outcome;
		} finally {
			await this.archiveRevocation;
			await this.close();
		}
	}
	private async close() {
		this.closed = true;
		this.lifetime.abort();
		clearTimeout(this.selfBindTimer);
		this.unwatch?.();
		clearTimeout(this.unboundTimer);
		process.off("SIGTERM", this.stop);
		process.off("SIGINT", this.stop);
		clearInterval(this.supervisorMonitor);
		this.server?.stop(true);
		this.unwatchStream?.();
		await this.stream?.close();
		await this.delivery.close();
		await this.codex?.close();
		await this.adapter.close();
		rmSync(this.socketDirectory, { recursive: true, force: true });
		removeRegistration(this.options.registration, this.registration.generation, this.registered);
		this.releaseRegistration?.();
		this.releaseContext?.();
	}
}

function removeRegistration(path: string, generation: string, registered: boolean) {
	if (!registered) return;

	try {
		if (readRegistration(path).generation === generation) unlinkSync(path);
	} catch {
		/* Host may have removed its registration. */
	}
}
