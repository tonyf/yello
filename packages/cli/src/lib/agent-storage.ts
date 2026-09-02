import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmdirSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
	type AgentConnection,
	generateKeypair,
	type HostIdentity,
	type ProviderConfig,
	type Storage,
} from "@auth/agent";
import { CliError } from "@/lib/json-output";

type SessionBinding = {
	agentId: string;
	serverUrl: string;
	approvalExpiresAt?: string;
	updatedAt: string;
};

type SessionOptions = {
	approvalExpiresAt?: string;
};

type PendingRegistrationBinding = SessionBinding;

type AgentState = {
	version: 2;
	host: HostIdentity | null;
	connections: Record<string, AgentConnection>;
	providers: Record<string, ProviderConfig>;
	sessions: Record<string, SessionBinding>;
	registrations: Record<string, PendingRegistrationBinding>;
	updatedAt: string;
};

function emptyState(): AgentState {
	return {
		version: 2,
		host: null,
		connections: {},
		providers: {},
		sessions: {},
		registrations: {},
		updatedAt: new Date(0).toISOString(),
	};
}

function configDir(): string {
	return process.env.YELLO_CONFIG_DIR ?? join(homedir(), ".config", "yello");
}

function agentStateFile(): string {
	return join(configDir(), "agent-auth-v2", "state.json");
}

export function hasLegacyCredentials(): boolean {
	return existsSync(join(configDir(), "agent-auth")) || existsSync(join(configDir(), "session.json"));
}

export type AgentSessionSource = "flag" | "environment";

export function resolveSessionKey(explicit?: string): { key: string; source: AgentSessionSource } {
	const explicitSelector = explicit?.trim();
	if (explicitSelector) return { key: `explicit:${explicitSelector}`, source: "flag" };
	const environmentSelector = process.env.YELLO_AGENT_SESSION?.trim();
	if (environmentSelector) return { key: `explicit:${environmentSelector}`, source: "environment" };
	throw new CliError("Select an agent session with --session or YELLO_AGENT_SESSION.", "agent_session_required");
}

/** Stable, collision-safe index for one harness identity at one server origin. */
export function sessionBindingKey(sessionKey: string, serverUrl: string): string {
	return `server-session:${JSON.stringify([serverUrl, sessionKey])}`;
}

function legacySessionAliases(sessionKey: string): string[] {
	if (!sessionKey.startsWith("explicit:")) return [];
	const selector = sessionKey.slice("explicit:".length);
	if (!selector) return [];
	if (selector.startsWith("legacy:")) {
		const legacyKey = selector.slice("legacy:".length);
		return legacyKey === "default" || legacyKey.startsWith("codex:") || legacyKey.startsWith("claude:")
			? [legacyKey]
			: [];
	}
	if (selector === "default" || selector.startsWith("codex:") || selector.startsWith("claude:")) {
		return [selector];
	}
	return [`codex:${selector}`, `claude:${selector}`];
}

function matchingBindings(
	bindings: Record<string, SessionBinding>,
	sessionKeys: readonly string[],
	serverUrl: string,
): Array<{ storageKey: string; binding: SessionBinding }> {
	const matches = new Map<string, SessionBinding>();
	for (const sessionKey of sessionKeys) {
		const scopedKey = sessionBindingKey(sessionKey, serverUrl);
		const scoped = bindings[scopedKey];
		if (scoped?.serverUrl === serverUrl) matches.set(scopedKey, scoped);
		const unscoped = bindings[sessionKey];
		if (unscoped?.serverUrl === serverUrl) matches.set(sessionKey, unscoped);
	}
	return [...matches].map(([storageKey, binding]) => ({ storageKey, binding }));
}

/** Hold one registration/approval workflow per server and harness session. */
export function acquireLoginLease(sessionKey: string, serverUrl: string): () => void {
	const root = join(configDir(), "agent-auth-v2");
	mkdirSync(root, { recursive: true, mode: 0o700 });
	const digest = createHash("sha256").update(`${serverUrl}\n${sessionKey}`).digest("hex");
	const lease = join(root, `login-${digest}.lock`);
	try {
		mkdirSync(lease, { mode: 0o700 });
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "EEXIST") {
			try {
				if (Date.now() - statSync(lease).mtimeMs > 15 * 60 * 1000) {
					rmdirSync(lease);
					mkdirSync(lease, { mode: 0o700 });
				} else {
					throw new CliError("A login is already in progress for this credential store.", "login_in_progress");
				}
			} catch (leaseError) {
				if (leaseError instanceof CliError) throw leaseError;
				throw new CliError("Unable to acquire the agent login lease.", "login_lease_error");
			}
		} else {
			throw error;
		}
	}
	let released = false;
	return () => {
		if (released) return;
		released = true;
		try {
			rmdirSync(lease);
		} catch {
			// The lease may already have been reclaimed after a forced shutdown.
		}
	};
}

function isFileSystemError(error: unknown, code: string): boolean {
	return error instanceof Error && "code" in error && error.code === code;
}

function waitForFileLock(): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}

function credentialStoreBusy(message = "Agent credential store is busy; retry the command."): CliError {
	return new CliError(message, "credential_store_busy");
}

function waitForCredentialLock(lock: string, deadline: number): void {
	try {
		if (Date.now() - statSync(lock).mtimeMs > 30_000) {
			rmdirSync(lock);
			return;
		}
	} catch (error) {
		if (isFileSystemError(error, "ENOENT")) return;
		if (Date.now() >= deadline) {
			throw credentialStoreBusy("Agent credential store lock could not be inspected.");
		}
	}
	if (Date.now() >= deadline) throw credentialStoreBusy();
	waitForFileLock();
}

function acquireCredentialLock(lock: string): void {
	const deadline = Date.now() + 2_000;
	for (;;) {
		try {
			mkdirSync(lock, { mode: 0o700 });
			return;
		} catch (error) {
			if (!isFileSystemError(error, "EEXIST")) throw error;
			waitForCredentialLock(lock, deadline);
		}
	}
}

function ensurePrivateDirectory(directory: string): void {
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	try {
		chmodSync(directory, 0o700);
	} catch {
		// Some filesystems do not implement POSIX modes.
	}
}

function writeStateFile(file: string, state: AgentState): void {
	state.updatedAt = new Date().toISOString();
	const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
	writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
	renameSync(temporary, file);
	try {
		chmodSync(file, 0o600);
	} catch {
		// Some filesystems do not implement POSIX modes.
	}
}

export class FileAgentStorage implements Storage {
	readonly file: string;
	/** Exact connection most recently written through this adapter instance. */
	lastSetAgentId: string | null = null;

	constructor(file = agentStateFile()) {
		this.file = file;
	}

	async getHostIdentity(): Promise<HostIdentity | null> {
		return this.read().host;
	}

	async setHostIdentity(host: HostIdentity): Promise<void> {
		this.update((state) => ({ ...state, host }));
	}

	async deleteHostIdentity(): Promise<void> {
		this.update((state) => ({ ...state, host: null }));
	}

	/** Create the shared SDK host once without overwriting a concurrent winner. */
	async ensureHostIdentity(): Promise<HostIdentity> {
		const existing = this.read().host;
		if (existing) return existing;
		const candidate: HostIdentity = { keypair: await generateKeypair(), createdAt: Date.now() };
		let selected = candidate;
		this.update((state) => {
			selected = state.host ?? candidate;
			return state.host ? state : { ...state, host: candidate };
		});
		return selected;
	}

	async getAgentConnection(agentId: string): Promise<AgentConnection | null> {
		return this.read().connections[agentId] ?? null;
	}

	async setAgentConnection(agentId: string, connection: AgentConnection): Promise<void> {
		this.lastSetAgentId = agentId;
		this.update((state) => ({
			...state,
			connections: { ...state.connections, [agentId]: connection },
		}));
	}

	async deleteAgentConnection(agentId: string): Promise<void> {
		this.update((state) => {
			const connections = { ...state.connections };
			delete connections[agentId];
			const sessions = Object.fromEntries(
				Object.entries(state.sessions).filter(([, binding]) => binding.agentId !== agentId),
			);
			return { ...state, connections, sessions };
		});
	}

	async listAgentConnections(): Promise<AgentConnection[]> {
		return Object.values(this.read().connections).sort((a, b) => a.createdAt - b.createdAt);
	}

	async getProviderConfig(issuer: string): Promise<ProviderConfig | null> {
		return this.read().providers[issuer] ?? null;
	}

	async setProviderConfig(issuer: string, config: ProviderConfig): Promise<void> {
		this.update((state) => ({
			...state,
			providers: { ...state.providers, [issuer]: config },
		}));
	}

	async listProviderConfigs(): Promise<ProviderConfig[]> {
		return Object.values(this.read().providers);
	}

	getSession(sessionKey: string, serverUrl: string): SessionBinding | null {
		return this.getBinding("sessions", sessionKey, serverUrl);
	}

	setSession(sessionKey: string, agentId: string, serverUrl: string, options: SessionOptions = {}): void {
		const storageKey = sessionBindingKey(sessionKey, serverUrl);
		this.update((state) => {
			const sessions = { ...state.sessions };
			if (sessions[sessionKey]?.serverUrl === serverUrl) delete sessions[sessionKey];
			sessions[storageKey] = {
				agentId,
				serverUrl,
				...(options.approvalExpiresAt ? { approvalExpiresAt: options.approvalExpiresAt } : {}),
				updatedAt: new Date().toISOString(),
			};
			return { ...state, sessions };
		});
	}

	getRegistration(sessionKey: string, serverUrl: string): PendingRegistrationBinding | null {
		return this.getBinding("registrations", sessionKey, serverUrl);
	}

	stageRegistration(sessionKey: string, agentId: string, serverUrl: string, options: SessionOptions = {}): void {
		const storageKey = sessionBindingKey(sessionKey, serverUrl);
		this.update((state) => ({
			...state,
			registrations: {
				...state.registrations,
				[storageKey]: {
					agentId,
					serverUrl,
					...(options.approvalExpiresAt ? { approvalExpiresAt: options.approvalExpiresAt } : {}),
					updatedAt: new Date().toISOString(),
				},
			},
		}));
	}

	commitRegistration(sessionKey: string, agentId: string, serverUrl: string): void {
		const storageKey = sessionBindingKey(sessionKey, serverUrl);
		this.update((state) => {
			const registrations = { ...state.registrations };
			delete registrations[storageKey];
			const sessions = {
				...state.sessions,
				[storageKey]: { agentId, serverUrl, updatedAt: new Date().toISOString() },
			};
			if (sessions[sessionKey]?.serverUrl === serverUrl) delete sessions[sessionKey];
			return { ...state, registrations, sessions };
		});
	}

	abortRegistration(sessionKey: string, agentId: string, serverUrl: string): void {
		const storageKey = sessionBindingKey(sessionKey, serverUrl);
		this.update((state) => {
			const registrations = { ...state.registrations };
			if (registrations[storageKey]?.agentId === agentId) delete registrations[storageKey];
			const referenced =
				Object.values(state.sessions).some((binding) => binding.agentId === agentId) ||
				Object.values(registrations).some((binding) => binding.agentId === agentId);
			if (referenced) return { ...state, registrations };
			const connections = { ...state.connections };
			delete connections[agentId];
			return { ...state, registrations, connections };
		});
	}

	deleteSession(sessionKey: string, serverUrl: string): void {
		const storageKey = sessionBindingKey(sessionKey, serverUrl);
		this.update((state) => {
			const sessions = { ...state.sessions };
			delete sessions[storageKey];
			if (sessions[sessionKey]?.serverUrl === serverUrl) delete sessions[sessionKey];
			return { ...state, sessions };
		});
	}

	/**
	 * Lazily move an early-v2 or inferred-harness binding into the explicitly
	 * selected slot. Prefixing the old storage key with `legacy:` provides a
	 * deterministic escape hatch when a new selector or another harness used
	 * the same ID.
	 */
	private getBinding(
		collection: "sessions" | "registrations",
		sessionKey: string,
		serverUrl: string,
	): SessionBinding | null {
		const storageKey = sessionBindingKey(sessionKey, serverUrl);
		const current = this.read()[collection][storageKey];
		if (current?.serverUrl === serverUrl) return current;

		const candidateKeys = [sessionKey, ...legacySessionAliases(sessionKey)];
		if (matchingBindings(this.read()[collection], candidateKeys, serverUrl).length === 0) return null;

		let migrated: SessionBinding | null = null;
		this.update((state) => {
			const bindings = state[collection];
			const winner = bindings[storageKey];
			if (winner?.serverUrl === serverUrl) {
				migrated = winner;
				return state;
			}

			const matches = matchingBindings(bindings, candidateKeys, serverUrl);
			if (matches.length === 0) return state;
			const agentIds = new Set(matches.map(({ binding }) => binding.agentId));
			if (agentIds.size > 1) {
				const selector = sessionKey.slice("explicit:".length);
				throw new CliError(
					`Multiple legacy agent sessions match "${selector}". Select one with --session legacy:codex:${selector} or --session legacy:claude:${selector}.`,
					"ambiguous_legacy_agent_session",
				);
			}

			const selected = matches.sort((a, b) => Date.parse(b.binding.updatedAt) - Date.parse(a.binding.updatedAt))[0]
				?.binding;
			if (!selected) return state;
			const next = { ...bindings, [storageKey]: selected };
			for (const match of matches) delete next[match.storageKey];
			migrated = selected;
			return { ...state, [collection]: next };
		});
		return migrated;
	}

	private read(): AgentState {
		if (!existsSync(this.file)) return emptyState();
		try {
			const file = lstatSync(this.file);
			if (file.isSymbolicLink() || !file.isFile()) throw new Error("credential path is not a regular file");
			if (typeof process.getuid === "function" && file.uid !== process.getuid()) {
				throw new Error("credential file is owned by another user");
			}
			chmodSync(this.file, 0o600);
			const parsed = JSON.parse(readFileSync(this.file, "utf8")) as Partial<AgentState>;
			if (parsed.version !== 2) throw new Error("unsupported version");
			return {
				version: 2,
				host: parsed.host ?? null,
				connections: parsed.connections ?? {},
				providers: parsed.providers ?? {},
				sessions: parsed.sessions ?? {},
				registrations: parsed.registrations ?? {},
				updatedAt: parsed.updatedAt ?? new Date(0).toISOString(),
			};
		} catch (error) {
			throw new CliError(`Agent credential store is invalid: ${this.file}`, "invalid_credential_store", undefined, {
				cause: error instanceof Error ? error.message : String(error),
			});
		}
	}

	private update(change: (state: AgentState) => AgentState): void {
		ensurePrivateDirectory(dirname(this.file));
		const lock = `${this.file}.lock`;
		acquireCredentialLock(lock);
		try {
			writeStateFile(this.file, change(this.read()));
		} finally {
			rmdirSync(lock);
		}
	}
}
