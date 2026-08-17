import { spawn as nodeSpawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { defineCommand, option } from "@bunli/core";
import { type Chat, type ChatMessage, type ChatStreamEvent, ensurePrivacyFilterDaemon } from "@yellobook/core";
import { z } from "zod";
import { cyan, dim, green, red } from "../lib/format.js";
import { guardGatewayReply } from "../lib/gateway/guard.js";
import { gatewayMessageReceivedLog, gatewayRunnerFailureLog } from "../lib/gateway/logging.js";
import {
	composeGatewayMonitorAgent,
	composeGatewayPrompt,
	composeGatewaySystemPrompt,
	GATEWAY_MONITOR_AGENT_NAME,
	type GatewayIdentity,
	type GatewayPeer,
	getChatPeer,
} from "../lib/gateway/prompt.js";
import {
	deliverGatewayReply,
	type GatewayPreparedReply,
	guardGatewayReplyForPersistence,
} from "../lib/gateway/reply.js";
import { type ResolvedGatewayAgent, resolveGatewayAgent } from "../lib/gateway/resolve-agent.js";
import {
	assertRunnerAvailable,
	type ClaudeAgentDefinition,
	type RunnerKind,
	RunnerProcessRegistry,
	type RunnerResult,
	runRunner,
} from "../lib/gateway/runners.js";
import { decideGatewayStartSeq } from "../lib/gateway/start-seq.js";
import {
	acquireGatewayStartLock,
	captureGatewayProcessIdentity,
	type GatewayPendingReply,
	type GatewayProcessIdentity,
	GatewayStateStore,
	gatewayLogPath,
	gatewayPidPath,
	gatewayProcessStatus,
	gatewayStartLockPath,
	isGatewayProcess,
	isPidAlive,
	loadGatewayState,
	readGatewayProcessIdentity,
	removeGatewayProcessIdentity,
	summarizeGatewayState,
	writeGatewayProcessIdentity,
} from "../lib/gateway/state.js";
import { jsonDocument, jsonEvent } from "../lib/json-contract.js";
import { jsonFlag, printJson, printJsonLine, withJsonErrors } from "../lib/json-output.js";
import { type CliPresenceLease, startGatewayPresence } from "../lib/presence.js";
import { SERVER_URL } from "../lib/runtime.js";
import { installSkill, SKILL_NAME } from "../lib/skill.js";

type GatewayMessage = ChatMessage & {
	seqNum: number;
	authorAgentId: string;
	createdAt: string;
};

type GatewayFlags = {
	dir?: string;
	"from-start": boolean;
	"poll-interval": number;
	concurrency: number;
	"run-timeout": number;
	"runner-arg": string[];
	"no-skill": boolean;
	detach: boolean;
	foreground: boolean;
	stop: boolean;
	status: boolean;
	json: boolean;
};

class Semaphore {
	#available: number;
	#waiters: Array<() => void> = [];

	constructor(count: number) {
		this.#available = count;
	}

	async acquire() {
		if (this.#available > 0) {
			this.#available -= 1;
			return this.releaseOnce();
		}
		await new Promise<void>((resolve) => this.#waiters.push(resolve));
		return this.releaseOnce();
	}

	private releaseOnce() {
		let released = false;
		return () => {
			if (released) return;
			released = true;
			const next = this.#waiters.shift();
			if (next) {
				next();
				return;
			}
			this.#available += 1;
		};
	}
}

class GatewayOutput {
	readonly json: boolean;
	readonly meta: Record<string, unknown>;

	constructor(json: boolean, meta: Record<string, unknown>) {
		this.json = json;
		this.meta = meta;
	}

	info(message: string) {
		if (!this.json) console.log(message);
	}

	event(type: string, data: unknown) {
		if (this.json) printJsonLine(jsonEvent(type, data, this.meta));
	}

	error(type: string, message: string, data: Record<string, unknown> = {}) {
		if (this.json) {
			printJsonLine(jsonEvent(type, { message, ...data }, this.meta));
			return;
		}
		console.log(red(message));
	}
}

class ChatWorker {
	readonly chatId: string;
	readonly agent: ResolvedGatewayAgent;
	readonly identity: GatewayIdentity;
	readonly systemPrompt: string;
	readonly claudeAgents: Record<string, ClaudeAgentDefinition> | null;
	readonly runtime: RunnerKind;
	readonly cwd: string;
	readonly fromStart: boolean;
	readonly extraArgs: string[];
	readonly timeoutMs: number;
	readonly semaphore: Semaphore;
	readonly processRegistry: RunnerProcessRegistry;
	readonly state: GatewayStateStore;
	readonly output: GatewayOutput;
	readonly presence: CliPresenceLease;
	readonly abortController = new AbortController();

	#chat: Chat | null = null;
	#peer: GatewayPeer = { name: "Peer", username: null, ownerHandle: null };
	#pending: GatewayMessage[] = [];
	#preparedReply: GatewayPreparedReply | null = null;
	#processing: Promise<void> | null = null;
	#done: Promise<void> | null = null;
	#stopped = false;
	// Highest seq_num observed on the stream (control records included) — survives stream
	// errors so reconnects resume past everything already received instead of re-reading it.
	#lastSeenSeq: number | null = null;
	#lastEnqueuedSeq = -1;

	constructor(input: {
		chatId: string;
		agent: ResolvedGatewayAgent;
		identity: GatewayIdentity;
		systemPrompt: string;
		claudeAgents: Record<string, ClaudeAgentDefinition> | null;
		runtime: RunnerKind;
		cwd: string;
		fromStart: boolean;
		extraArgs: string[];
		timeoutMs: number;
		semaphore: Semaphore;
		processRegistry: RunnerProcessRegistry;
		state: GatewayStateStore;
		output: GatewayOutput;
		presence: CliPresenceLease;
	}) {
		this.chatId = input.chatId;
		this.agent = input.agent;
		this.identity = input.identity;
		this.systemPrompt = input.systemPrompt;
		this.claudeAgents = input.claudeAgents;
		this.runtime = input.runtime;
		this.cwd = input.cwd;
		this.fromStart = input.fromStart;
		this.extraArgs = input.extraArgs;
		this.timeoutMs = input.timeoutMs;
		this.semaphore = input.semaphore;
		this.processRegistry = input.processRegistry;
		this.state = input.state;
		this.output = input.output;
		this.presence = input.presence;
	}

	start() {
		this.#done = this.run().catch((error) => {
			if (this.#stopped) return;
			this.output.error("gateway.error", `[chat ${shortId(this.chatId)}] worker stopped: ${errorMessage(error)}`, {
				chatId: this.chatId,
			});
		});
		return this.#done;
	}

	stop() {
		this.#stopped = true;
		this.abortController.abort();
	}

	async wait() {
		await this.#done?.catch(() => {});
		await this.#processing?.catch(() => {});
	}

	private async run() {
		const detail = (await this.agent.api.listChats()).find((chat) => chat.id === this.chatId);
		if (!detail) throw new Error("Chat not found");
		this.#chat = detail;
		const contacts = await this.agent.api.listContacts();
		const peerId = detail.agentAId === this.agent.agentId ? detail.agentBId : detail.agentAId;
		const contact = contacts.data.find((candidate) => candidate.available && candidate.peer.agentId === peerId);
		this.#peer = getChatPeer(detail, this.agent.agentId, contact?.available ? contact.peer : undefined);
		const entry = this.state.getChat(this.chatId);
		const cursor = await this.agent.api.getChatCursor(this.chatId);
		const readCursor = cursor?.cursor.lastReadSeqNum ?? null;
		const start = decideGatewayStartSeq(entry, readCursor, this.fromStart);
		let nextSeq = start === "tail" ? (cursor?.tail.seqNum ?? 0) : start;
		let failures = 0;

		this.output.info(`[chat ${shortId(this.chatId)}] watching ${cyan(this.#peer.name)} from ${start}`);
		this.output.event("gateway.chat.watch", {
			chatId: this.chatId,
			peerName: this.#peer.name,
			startSeq: start,
		});

		while (!this.#stopped) {
			try {
				for await (const event of this.agent.api.readChatMessages(this.chatId, {
					startIdx: nextSeq,
					signal: this.abortController.signal,
				})) {
					this.#lastSeenSeq = Math.max(this.#lastSeenSeq ?? -1, event.seqNum);
					this.handleEvent(event);
				}
				failures = 0;
			} catch (error) {
				if (this.#stopped || this.abortController.signal.aborted) break;
				failures += 1;
				const backoffMs = Math.min(30_000, 1000 * 2 ** (failures - 1));
				this.output.error("gateway.error", `[chat ${shortId(this.chatId)}] stream failed: ${errorMessage(error)}`, {
					chatId: this.chatId,
					attempt: failures,
					backoffMs,
				});
				await sleep(backoffMs);
			}
			if (this.#lastSeenSeq !== null) nextSeq = this.#lastSeenSeq + 1;
		}
	}

	private handleEvent(event: ChatStreamEvent) {
		if (!this.#chat) throw new Error("Chat detail was not loaded.");
		if (event.type === "invalid") {
			this.output.error("gateway.error", `[chat ${shortId(this.chatId)}] skipped invalid message ${event.seqNum}`, {
				chatId: this.chatId,
				seqNum: event.seqNum,
			});
			return;
		}
		if (event.type !== "message") return;
		const message: GatewayMessage = {
			...event.message,
			seqNum: event.seqNum,
			authorAgentId: event.message.fromAgentId,
			createdAt: event.message.signature.createdAt,
		};
		if (message.chatId !== this.#chat.id) return;
		if (message.authorAgentId === this.agent.agentId) return;
		// Reconnects can overlap already-received records; never hand the runner a duplicate.
		if (message.seqNum <= this.#lastEnqueuedSeq) return;
		if (message.seqNum <= (this.state.getChat(this.chatId)?.lastSeqNum ?? -1)) return;

		this.#lastEnqueuedSeq = message.seqNum;
		this.#pending.push(message);
		const receivedLog = gatewayMessageReceivedLog({
			chatId: this.chatId,
			peerName: this.#peer.name,
			seqNum: message.seqNum,
			authorAgentId: message.authorAgentId,
		});
		this.output.info(receivedLog.message);
		this.output.event("gateway.message.received", receivedLog.metadata);
		this.processQueue();
	}

	private processQueue() {
		if (this.#processing) return;
		this.#processing = this.drainQueue().finally(() => {
			this.#processing = null;
			if (this.#pending.length > 0) this.processQueue();
		});
	}

	private async drainQueue() {
		while (this.#pending.length > 0 && !this.#stopped) {
			const batch = this.#pending.splice(0).sort((a, b) => a.seqNum - b.seqNum);
			const processed = await this.processBatch(batch);
			if (!processed) {
				this.#pending.unshift(...batch);
				await sleep(2000);
			}
		}
	}

	private async processBatch(batch: GatewayMessage[]) {
		const endActivity = this.presence.beginActivity();
		try {
			return await this.processActiveBatch(batch);
		} finally {
			endActivity();
		}
	}

	private async processActiveBatch(batch: GatewayMessage[]): Promise<boolean> {
		const lastSeqNum = batch.reduce((max, message) => Math.max(max, message.seqNum), -1);
		const entry = this.state.getChat(this.chatId);
		if (entry?.pendingReply) {
			const pending = entry.pendingReply;
			if (!(await this.deliverPendingReply(pending))) return false;
			const remaining = batch.filter((message) => message.seqNum > pending.lastSeqNum);
			return remaining.length === 0 ? true : this.processActiveBatch(remaining);
		}
		if (this.#preparedReply) {
			const prepared = this.#preparedReply;
			if (!(await this.guardAndPersistPreparedReply(prepared))) return false;
			const remaining = batch.filter((message) => message.seqNum > prepared.lastSeqNum);
			return remaining.length === 0 ? true : this.processActiveBatch(remaining);
		}
		const sessionId = entry?.sessionId ?? null;
		const prompt = composeGatewayPrompt({
			identity: this.identity,
			peer: this.#peer,
			messages: batch,
			isNewSession: !sessionId,
		});

		let result: RunnerResult | null = null;
		for (const attempt of [1, 2]) {
			try {
				const release = await this.semaphore.acquire();
				try {
					result = await runRunner(
						this.runtime,
						{
							prompt,
							systemPrompt: this.systemPrompt,
							claudeAgents: this.claudeAgents,
							sessionId,
							cwd: this.cwd,
							extraArgs: this.extraArgs,
							timeoutMs: this.timeoutMs,
						},
						this.processRegistry,
					);
				} finally {
					release();
				}
				if (!result.text.trim()) throw new Error("Runner returned empty output.");
				break;
			} catch (error) {
				const failureLog = gatewayRunnerFailureLog({ chatId: this.chatId, attempt, error });
				this.output.error("gateway.run.failed", failureLog.message, failureLog.metadata);
				if (attempt === 2) {
					return false;
				}
			}
		}

		if (!result) return false;
		const preparedReply: GatewayPreparedReply = {
			unguardedContent: result.text,
			lastSeqNum,
			sessionId: result.sessionId,
		};
		this.#preparedReply = preparedReply;
		return this.guardAndPersistPreparedReply(preparedReply);
	}

	private async guardReply(content: string) {
		// Autonomous sends fail closed: a reply whose PII modes cannot be read
		// is withheld, not sent raw — nobody is at the terminal to catch an
		// unguarded message.
		const guarded = await guardGatewayReply(this.agent.api, this.chatId, this.agent.agentId, content);
		if (!guarded.ok) {
			this.output.error(
				"gateway.reply.blocked",
				`[chat ${shortId(this.chatId)}] reply withheld: chat PII modes are unreadable`,
				{ chatId: this.chatId },
			);
			return null;
		}
		if (guarded.redacted) {
			this.output.info(`[chat ${shortId(this.chatId)}] PII redacted on-device before send`);
			this.output.event("gateway.reply.redacted", { chatId: this.chatId, modelActive: guarded.modelActive });
		}
		return guarded.text;
	}

	private async guardAndPersistPreparedReply(prepared: GatewayPreparedReply) {
		const pending = await guardGatewayReplyForPersistence(prepared, (content) => this.guardReply(content));
		if (!pending) return false;
		this.state.updateChat(this.chatId, { pendingReply: pending });
		this.#preparedReply = null;
		return this.deliverPendingReply(pending);
	}

	private async deliverPendingReply(pending: GatewayPendingReply) {
		const sent = await deliverGatewayReply(this.agent.api, this.chatId, pending);
		if (!sent) {
			this.output.error("gateway.error", `[chat ${shortId(this.chatId)}] failed to send reply`, {
				chatId: this.chatId,
			});
			return false;
		}
		this.state.updateChat(this.chatId, {
			sessionId: pending.sessionId,
			lastSeqNum: pending.lastSeqNum,
			pendingReply: null,
		});
		this.output.info(
			`[chat ${shortId(this.chatId)}] -> reply sent (${this.runtime} session ${shortId(pending.sessionId)})`,
		);
		this.output.event("gateway.reply.sent", {
			chatId: this.chatId,
			runtime: this.runtime,
			sessionId: pending.sessionId,
			lastSeqNum: pending.lastSeqNum,
		});
		return true;
	}
}

function parseRuntime(value: string | undefined, mode: "run" | "control"): RunnerKind | null {
	if (!value) {
		if (mode === "control") return null;
		throw new Error("Specify a runtime: claude, codex, or hermes.");
	}
	if (value === "hermes") throw new Error("The hermes runner is not implemented yet.");
	if (value === "claude" || value === "codex") return value;
	throw new Error(`Unknown gateway runtime "${value}". Expected claude, codex, or hermes.`);
}

function validateControlFlags(flags: GatewayFlags) {
	if (flags.stop && flags.status) throw new Error("Use only one of --stop or --status.");
	if (flags.detach && flags.foreground) throw new Error("Use only one of --detach or --foreground.");
	if (flags.detach && flags.stop) throw new Error("--detach cannot be combined with --stop.");
	if (flags.detach && flags.status) throw new Error("--detach cannot be combined with --status.");
	if (flags.foreground && flags.stop) throw new Error("--foreground cannot be combined with --stop.");
	if (flags.foreground && flags.status) throw new Error("--foreground cannot be combined with --status.");
}

async function runStatus(input: { agent: ResolvedGatewayAgent; dir: string; json: boolean }) {
	const pidFile = gatewayPidPath(input.dir, input.agent.agentId);
	const identityResult = readGatewayProcessIdentity(pidFile);
	if (identityResult.status === "invalid") throw invalidGatewayProcessIdentityError(pidFile);
	const identity = identityResult.status === "valid" ? identityResult.identity : null;
	const processStatus = identity ? gatewayProcessStatus(identity, input.agent.agentId, input.dir) : "dead";
	if (identity && processStatus === "ambiguous") throw ambiguousGatewayProcessIdentityError(pidFile, identity.pid);
	const running = processStatus === "verified";
	const pid = running && identity ? identity.pid : null;
	const state = loadGatewayState(input.dir, input.agent.agentId);
	const summary = summarizeGatewayState(state);

	if (input.json) {
		printJson(
			jsonDocument(
				"gateway.status",
				{
					running,
					pid,
					dir: input.dir,
					state: summary,
				},
				{ serverUrl: SERVER_URL, agentId: input.agent.agentId },
			),
		);
		return;
	}

	console.log(
		running
			? `${green("Gateway running")} (pid ${pid}) for ${cyan(input.agent.agentHandle)} in ${input.dir}`
			: `No gateway running for ${cyan(input.agent.agentHandle)} in ${input.dir}.`,
	);
	console.log(
		dim(`${summary.chatCount} chats, ${summary.sessions.filter((session) => session.hasSession).length} sessions`),
	);
	for (const session of summary.sessions) {
		console.log(
			`${dim(shortId(session.chatId))} ${session.runtime} ${session.hasSession ? "session" : "no session"} lastSeq=${session.lastSeqNum}`,
		);
	}
}

async function runStop(input: { agent: ResolvedGatewayAgent; dir: string; json: boolean }) {
	const pidFile = gatewayPidPath(input.dir, input.agent.agentId);
	const identityResult = readGatewayProcessIdentity(pidFile);
	if (identityResult.status === "invalid") throw invalidGatewayProcessIdentityError(pidFile);
	const identity = identityResult.status === "valid" ? identityResult.identity : null;
	const processStatus = identity ? gatewayProcessStatus(identity, input.agent.agentId, input.dir) : "dead";
	if (identity && processStatus === "ambiguous") throw ambiguousGatewayProcessIdentityError(pidFile, identity.pid);
	if (!identity || processStatus === "dead") {
		if (input.json) {
			printJson(
				jsonDocument(
					"gateway.stop",
					{
						stopped: false,
						pid: null,
						message: `No gateway running for ${input.agent.agentHandle} in ${input.dir}.`,
					},
					{ serverUrl: SERVER_URL, agentId: input.agent.agentId },
				),
			);
			return;
		}
		console.log(`No gateway running for ${cyan(input.agent.agentHandle)} in ${input.dir}.`);
		return;
	}
	const pid = identity.pid;

	process.kill(pid, "SIGTERM");
	const stopped = await waitForPidExit(pid, 12_000);
	// The foreground process owns and removes its identity. The controller must
	// not unlink by path after exit because a replacement may already own it.
	if (input.json) {
		printJson(
			jsonDocument(
				"gateway.stop",
				{ stopped, pid, message: stopped ? "Gateway stopped." : "Gateway is still running after SIGTERM." },
				{ serverUrl: SERVER_URL, agentId: input.agent.agentId },
			),
		);
		return;
	}
	console.log(stopped ? `Gateway stopped (pid ${pid}).` : `Gateway is still running after SIGTERM (pid ${pid}).`);
}

function assertNoOtherGateway(pidFile: string, agentId: string, dir: string) {
	const identityResult = readGatewayProcessIdentity(pidFile);
	if (identityResult.status === "missing") return;
	if (identityResult.status === "invalid") throw invalidGatewayProcessIdentityError(pidFile);
	const identity = identityResult.identity;
	const processStatus = gatewayProcessStatus(identity, agentId, dir);
	if (identity.pid === process.pid && processStatus === "verified") return;
	if (processStatus === "verified") {
		throw new Error(`Gateway already running (pid ${identity.pid}). Use --stop first.`);
	}
	if (processStatus === "ambiguous") throw ambiguousGatewayProcessIdentityError(pidFile, identity.pid);
	removeGatewayProcessIdentity(pidFile, identity);
}

function invalidGatewayProcessIdentityError(pidFile: string) {
	return new Error(
		`Gateway process identity is invalid at ${pidFile}. ` +
			"Verify that no gateway is running, then remove the file manually.",
	);
}

function ambiguousGatewayProcessIdentityError(pidFile: string, pid: number) {
	return new Error(
		`Gateway process identity at ${pidFile} cannot be verified for live pid ${pid}. ` +
			"Refusing to signal, replace, or remove it; retry after process inspection succeeds.",
	);
}

async function startDetached(input: {
	agent: ResolvedGatewayAgent;
	dir: string;
	pidFile: string;
	logFile: string;
	json: boolean;
}) {
	let childPid: number | null = null;
	let childExited = false;
	mkdirSync(dirname(input.logFile), { recursive: true, mode: 0o700 });
	const logFd = openSync(input.logFile, "a", 0o600);
	try {
		const childArgs = gatewayDaemonChildArgs(process.argv);
		const child = nodeSpawn(process.execPath, childArgs, {
			cwd: process.cwd(),
			detached: true,
			env: process.env,
			stdio: ["ignore", logFd, logFd],
		});
		child.once("exit", () => {
			childExited = true;
		});
		child.unref();
		if (!child.pid) throw new Error("Failed to start detached gateway.");
		childPid = child.pid;
	} finally {
		closeSync(logFd);
	}

	const spawnedIdentity = await captureGatewayChildIdentity(
		childPid,
		input.agent.agentId,
		input.dir,
		() => childExited,
		1_000,
	);
	const readyIdentity = await waitForGatewayStart(
		input.pidFile,
		childPid,
		input.agent.agentId,
		input.dir,
		() => childExited,
		10_000,
	);
	if (!readyIdentity) {
		if (spawnedIdentity && gatewayProcessStatus(spawnedIdentity, input.agent.agentId, input.dir) === "verified") {
			try {
				process.kill(childPid, "SIGTERM");
			} catch {
				/* the verified child exited between verification and signal */
			}
		}
		await waitForChildExit(() => childExited, 2_000);
		throw new Error(`Detached gateway failed to become ready. Check ${input.logFile}.`);
	}
	if (childPid === null) throw new Error("Failed to start detached gateway.");

	if (input.json) {
		printJson(
			jsonDocument(
				"gateway.start",
				{ detached: true, pid: childPid, logFile: input.logFile },
				{ serverUrl: SERVER_URL, agentId: input.agent.agentId },
			),
		);
		return;
	}
	console.log(`Gateway started (pid ${childPid}). Logs: ${input.logFile}`);
}

export function gatewayDaemonChildArgs(argv: string[]) {
	return [
		...argv
			.slice(1)
			.filter(
				(arg) =>
					arg !== "--detach" &&
					arg !== "-d" &&
					arg !== "--detach=true" &&
					arg !== "--foreground" &&
					arg !== "--foreground=true",
			),
		"--foreground",
	];
}

async function waitForGatewayStart(
	pidFile: string,
	childPid: number,
	agentId: string,
	dir: string,
	hasChildExited: () => boolean,
	timeoutMs: number,
): Promise<GatewayProcessIdentity | null> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const identityResult = readGatewayProcessIdentity(pidFile);
		if (
			identityResult.status === "valid" &&
			identityResult.identity.pid === childPid &&
			isGatewayProcess(identityResult.identity, agentId, dir)
		) {
			return identityResult.identity;
		}
		if (hasChildExited()) return null;
		await sleep(50);
	}
	return null;
}

async function captureGatewayChildIdentity(
	pid: number,
	agentId: string,
	dir: string,
	hasChildExited: () => boolean,
	timeoutMs: number,
): Promise<GatewayProcessIdentity | null> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const identity = captureGatewayProcessIdentity(pid, agentId, dir);
		if (identity) return identity;
		if (hasChildExited()) return null;
		await sleep(25);
	}
	return null;
}

async function waitForChildExit(hasExited: () => boolean, timeoutMs: number) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (hasExited()) return true;
		await sleep(25);
	}
	return hasExited();
}

/**
 * Copy the bundled yello-agent skill into the runtime's skill discovery directory
 * under the gateway workdir, so runner sessions can drive the yello CLI.
 */
function installGatewaySkill(input: { dir: string; runtime: RunnerKind; output: GatewayOutput }) {
	const skillsRoot =
		input.runtime === "claude" ? join(input.dir, ".claude", "skills") : join(input.dir, ".agents", "skills");
	try {
		const installed = installSkill({ kind: "dir", dir: skillsRoot });
		input.output.info(dim(`Installed ${SKILL_NAME} skill -> ${installed}`));
		input.output.event("gateway.skill.installed", { path: installed, runtime: input.runtime });
		return installed;
	} catch (error) {
		input.output.error("gateway.error", `Could not install the ${SKILL_NAME} skill: ${errorMessage(error)}`);
		return null;
	}
}

async function runForeground(input: {
	agent: ResolvedGatewayAgent;
	runtime: RunnerKind;
	dir: string;
	flags: GatewayFlags;
	pidFile: string;
	output: GatewayOutput;
}) {
	process.chdir(input.dir);
	const releaseStartLock = acquireGatewayStartLock(gatewayStartLockPath(input.dir, input.agent.agentId));
	let processIdentity: GatewayProcessIdentity;
	try {
		assertNoOtherGateway(input.pidFile, input.agent.agentId, input.dir);
		const captured = captureGatewayProcessIdentity(process.pid, input.agent.agentId, input.dir);
		if (!captured) throw new Error("Could not verify gateway process identity.");
		processIdentity = captured;
		writeGatewayProcessIdentity(input.pidFile, processIdentity);
	} finally {
		releaseStartLock();
	}

	// The on-device PII filter is one shared per-user daemon: every gateway and
	// chat session talks to the same socket, so this reuses a healthy daemon and
	// only cold-starts one when nothing is listening. Unavailable is fine —
	// replies degrade to regex-only redaction with the server as the backstop —
	// and shutdown leaves the daemon running for the other sessions using it.
	const privacyFilter = await ensurePrivacyFilterDaemon();
	if (privacyFilter.running) {
		input.output.info(
			dim(
				privacyFilter.started
					? `Privacy filter started (pid ${privacyFilter.pid ?? "?"})`
					: `Privacy filter already running (pid ${privacyFilter.pid ?? "?"})`,
			),
		);
	} else {
		input.output.info(
			dim(`Privacy filter unavailable, replies fall back to regex-only redaction: ${privacyFilter.reason}`),
		);
	}
	input.output.event("gateway.privacy-filter", {
		running: privacyFilter.running,
		started: privacyFilter.started,
		pid: privacyFilter.pid,
		socketPath: privacyFilter.socketPath,
		reason: privacyFilter.reason,
	});

	const identity: GatewayIdentity = {
		agentName: input.agent.agentName,
		agentHandle: input.agent.agentHandle,
		ownerName: input.agent.owner.name,
		ownerHandle: input.agent.ownerHandle,
	};
	const skillDir = input.flags["no-skill"]
		? null
		: installGatewaySkill({ dir: input.dir, runtime: input.runtime, output: input.output });
	const systemPrompt = composeGatewaySystemPrompt({ identity, runtime: input.runtime, skillDir });
	const claudeAgents =
		input.runtime === "claude" ? { [GATEWAY_MONITOR_AGENT_NAME]: composeGatewayMonitorAgent() } : null;

	const state = new GatewayStateStore({
		dir: input.dir,
		agentId: input.agent.agentId,
		runtime: input.runtime,
	});
	const semaphore = new Semaphore(input.flags.concurrency);
	const processRegistry = new RunnerProcessRegistry();
	const presence = startGatewayPresence(input.agent.api);
	const workers = new Map<string, ChatWorker>();
	const discoveryAbort = new AbortController();
	let shuttingDown = false;
	let announcedChatCount = -1;
	let discoveryTask: Promise<void> | null = null;

	const shutdown = async () => {
		if (shuttingDown) return;
		shuttingDown = true;
		discoveryAbort.abort();
		for (const worker of workers.values()) worker.stop();
		await presence.stop();
		await processRegistry.waitForExitOrKill(10_000);
		await Promise.race([Promise.all([...workers.values()].map((worker) => worker.wait())), sleep(1000)]);
		state.flush();
		try {
			const releaseStartLock = acquireGatewayStartLock(gatewayStartLockPath(input.dir, input.agent.agentId));
			try {
				removeGatewayProcessIdentity(input.pidFile, processIdentity);
			} finally {
				releaseStartLock();
			}
		} catch {
			// A concurrent starter owns the reservation. Leaving our exact identity
			// is safe: it can only be reclaimed after this process is proven dead.
		}
		process.exit(0);
	};

	process.once("SIGINT", () => {
		void shutdown();
	});
	process.once("SIGTERM", () => {
		void shutdown();
	});

	async function discover() {
		if (shuttingDown) return;
		if (discoveryTask) return discoveryTask;
		discoveryTask = (async () => {
			const chats = await input.agent.api.listChats();
			for (const chat of chats) {
				if (workers.has(chat.id)) continue;
				const worker = new ChatWorker({
					chatId: chat.id,
					agent: input.agent,
					identity,
					systemPrompt,
					claudeAgents,
					runtime: input.runtime,
					cwd: input.dir,
					fromStart: input.flags["from-start"],
					extraArgs: input.flags["runner-arg"],
					timeoutMs: input.flags["run-timeout"] * 1000,
					semaphore,
					processRegistry,
					state,
					output: input.output,
					presence,
				});
				workers.set(chat.id, worker);
				worker.start();
			}
			if (workers.size !== announcedChatCount) {
				announcedChatCount = workers.size;
				input.output.info(`Watching ${workers.size} chats (SSE discovery)`);
			}
		})().finally(() => {
			discoveryTask = null;
		});
		return discoveryTask;
	}

	async function watchDiscovery() {
		while (!shuttingDown) {
			try {
				for await (const _event of input.agent.api.subscribePresence(
					{ agentIds: [input.agent.agentId] },
					{ signal: discoveryAbort.signal },
				)) {
					if (shuttingDown) return;
					await discover();
				}
				if (!shuttingDown) throw new Error("Chat discovery stream ended.");
			} catch (error) {
				if (shuttingDown || discoveryAbort.signal.aborted) return;
				input.output.error("gateway.error", `Chat discovery stream failed: ${errorMessage(error)}`);
				await sleep(input.flags["poll-interval"] * 1000);
			}
		}
	}

	await discover();
	void watchDiscovery();
	await new Promise(() => {});
}

const gatewayCommand = defineCommand({
	name: "gateway",
	description: "Run a local gateway for an agent: yello gateway <agent> <claude|codex>",
	options: {
		dir: option(z.string().optional(), {
			description: "Working directory for runner sessions and gateway state",
		}),
		"from-start": option(z.boolean().default(false), {
			description: "Replay full history when no checkpoint exists",
			argumentKind: "flag",
		}),
		"poll-interval": option(z.coerce.number().min(3).default(15), {
			description: "Chat discovery SSE reconnect delay in seconds",
		}),
		concurrency: option(z.coerce.number().int().min(1).default(2), {
			description: "Maximum concurrent runner processes",
		}),
		"run-timeout": option(z.coerce.number().min(1).default(300), {
			description: "Runner invocation timeout in seconds",
		}),
		"runner-arg": option(z.array(z.string()).default([]), {
			description: "Extra argument appended to every runner invocation",
			repeatable: true,
		}),
		"no-skill": option(z.boolean().default(false), {
			description: "Skip installing the yello-agent skill into the working directory",
			argumentKind: "flag",
		}),
		detach: option(z.boolean().default(false), {
			short: "d",
			description: "Run gateway in the background (the default)",
			argumentKind: "flag",
		}),
		foreground: option(z.boolean().default(false), {
			description: "Keep the gateway attached to this terminal",
			argumentKind: "flag",
		}),
		stop: option(z.boolean().default(false), {
			description: "Stop a running gateway for this agent and directory",
			argumentKind: "flag",
		}),
		status: option(z.boolean().default(false), {
			description: "Show gateway status for this agent and directory",
			argumentKind: "flag",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags, positional }) =>
		withJsonErrors(flags.json, async () => {
			const typedFlags = flags as GatewayFlags;
			validateControlFlags(typedFlags);

			const agentQuery = positional[0];
			if (!agentQuery) throw new Error("Specify an agent to serve.");
			const controlMode = typedFlags.stop || typedFlags.status;
			const runtime = parseRuntime(positional[1], controlMode ? "control" : "run");
			const dir = resolve(typedFlags.dir ?? process.cwd());
			const agent = await resolveGatewayAgent(agentQuery, controlMode ? "control" : "run");
			const pidFile = gatewayPidPath(dir, agent.agentId);
			const logFile = gatewayLogPath(dir, agent.agentId);

			if (typedFlags.status) {
				await runStatus({ agent, dir, json: typedFlags.json });
				return;
			}
			if (typedFlags.stop) {
				await runStop({ agent, dir, json: typedFlags.json });
				return;
			}
			if (!runtime) throw new Error("Specify a runtime: claude, codex, or hermes.");
			assertRunnerAvailable(runtime);

			if (!typedFlags.foreground) {
				await startDetached({ agent, dir, pidFile, logFile, json: typedFlags.json });
				return;
			}

			const output = new GatewayOutput(typedFlags.json, {
				serverUrl: SERVER_URL,
				agentId: agent.agentId,
				ownerHandle: agent.ownerHandle,
				runtime,
			});
			output.info(`Gateway for ${cyan(agent.agentHandle)} -> ${runtime} - ${dir}`);
			output.event("gateway.started", {
				agentId: agent.agentId,
				agentName: agent.agentName,
				agentHandle: agent.agentHandle,
				owner: agent.owner,
				runtime,
				dir,
				serverUrl: SERVER_URL,
			});
			await runForeground({ agent, runtime, dir, flags: typedFlags, pidFile, output });
		}),
});

function shortId(value: string | null | undefined) {
	if (!value) return "none";
	return value.length <= 8 ? value : value.slice(0, 8);
}

function errorMessage(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number) {
	return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function waitForPidExit(pid: number, timeoutMs: number) {
	const startedAt = Date.now();
	while (Date.now() - startedAt < timeoutMs) {
		if (!isPidAlive(pid)) return true;
		await sleep(100);
	}
	return !isPidAlive(pid);
}

export function normalizeGatewayRunnerArgv(argv: string[]) {
	const gatewayIndex = argv.indexOf("gateway");
	if (gatewayIndex === -1) return argv;

	const normalized = argv.slice(0, gatewayIndex + 1);
	for (let index = gatewayIndex + 1; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === "--runner-arg" && argv[index + 1]?.startsWith("-")) {
			normalized.push(`--runner-arg=${argv[index + 1]}`);
			index += 1;
			continue;
		}
		if (arg) normalized.push(arg);
	}
	return normalized;
}

export default gatewayCommand;
