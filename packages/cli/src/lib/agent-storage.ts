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

export type IdentitySwarm = {
	id: string;
	name: string;
	role: string;
	kind: "orchestrator" | "worker";
};

/** Local credentials for one handle at one server. */
export type IdentityRecord = {
	agentId: string;
	serverUrl: string;
	handle: string;
	profileId?: string;
	name?: string;
	kind?: "ephemeral" | "persistent";
	swarms?: IdentitySwarm[];
	/** Set while a browser approval for this handle is outstanding. */
	pending?: { approvalExpiresAt?: string };
	createdAt: string;
	updatedAt: string;
};

export type IdentityDetails = Pick<IdentityRecord, "profileId" | "name" | "kind" | "swarms">;

/** A registration whose handle is not known until the browser approves it. */
export type PendingCreation = {
	agentId: string;
	serverUrl: string;
	approvalExpiresAt?: string;
	createdAt: string;
};

type AgentState = {
	version: 3;
	host: HostIdentity | null;
	connections: Record<string, AgentConnection>;
	providers: Record<string, ProviderConfig>;
	identities: Record<string, IdentityRecord>;
	pendingCreations: Record<string, PendingCreation>;
	updatedAt: string;
};

function emptyState(): AgentState {
	return {
		version: 3,
		host: null,
		connections: {},
		providers: {},
		identities: {},
		pendingCreations: {},
		updatedAt: new Date(0).toISOString(),
	};
}

function configDir(): string {
	return process.env.YELLO_CONFIG_DIR ?? join(homedir(), ".config", "yello");
}

const STORE_DIRECTORY = "agent-auth";

function agentStateFile(): string {
	return join(configDir(), STORE_DIRECTORY, "state.json");
}

/** Stable index for one handle at one server origin. */
export function identityKey(handle: string, serverUrl: string): string {
	return `identity:${JSON.stringify([serverUrl, handle])}`;
}

/** Hold one registration or approval workflow per server and handle. */
export function acquireLoginLease(scope: string, serverUrl: string): () => void {
	const root = join(configDir(), STORE_DIRECTORY);
	mkdirSync(root, { recursive: true, mode: 0o700 });
	const digest = createHash("sha256").update(`${serverUrl}\n${scope}`).digest("hex");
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

function referencesAgent(state: AgentState, agentId: string): boolean {
	return (
		Object.values(state.identities).some((identity) => identity.agentId === agentId) ||
		Object.values(state.pendingCreations).some((pending) => pending.agentId === agentId)
	);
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

	/** Remove a connection and every identity or pending creation that pointed at it. */
	async deleteAgentConnection(agentId: string): Promise<void> {
		this.update((state) => {
			const connections = { ...state.connections };
			delete connections[agentId];
			const identities = Object.fromEntries(
				Object.entries(state.identities).filter(([, identity]) => identity.agentId !== agentId),
			);
			const pendingCreations = Object.fromEntries(
				Object.entries(state.pendingCreations).filter(([, pending]) => pending.agentId !== agentId),
			);
			return { ...state, connections, identities, pendingCreations };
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

	getIdentity(handle: string, serverUrl: string): IdentityRecord | null {
		const identity = this.read().identities[identityKey(handle, serverUrl)];
		return identity?.serverUrl === serverUrl ? identity : null;
	}

	listIdentities(serverUrl: string): IdentityRecord[] {
		return Object.values(this.read().identities)
			.filter((identity) => identity.serverUrl === serverUrl)
			.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	}

	/** Bind a handle to active credentials, clearing any pending approval for it. */
	setIdentity(handle: string, serverUrl: string, agentId: string, details: IdentityDetails = {}): IdentityRecord {
		const key = identityKey(handle, serverUrl);
		const now = new Date().toISOString();
		let written: IdentityRecord | undefined;
		this.update((state) => {
			const previous = state.identities[key];
			written = {
				...previous,
				...details,
				agentId,
				serverUrl,
				handle,
				createdAt: previous?.createdAt ?? now,
				updatedAt: now,
			};
			delete written.pending;
			return { ...state, identities: { ...state.identities, [key]: written } };
		});
		if (!written) throw new Error("Unable to write identity");
		return written;
	}

	/** Record a registration awaiting browser approval for a known handle. */
	stagePendingIdentity(handle: string, serverUrl: string, agentId: string, approvalExpiresAt?: string): void {
		const key = identityKey(handle, serverUrl);
		const now = new Date().toISOString();
		this.update((state) => {
			const previous = state.identities[key];
			const identity: IdentityRecord = {
				...previous,
				agentId,
				serverUrl,
				handle,
				pending: approvalExpiresAt ? { approvalExpiresAt } : {},
				createdAt: previous?.createdAt ?? now,
				updatedAt: now,
			};
			return { ...state, identities: { ...state.identities, [key]: identity } };
		});
	}

	deleteIdentity(handle: string, serverUrl: string): void {
		const key = identityKey(handle, serverUrl);
		this.update((state) => {
			const identities = { ...state.identities };
			delete identities[key];
			return { ...state, identities };
		});
	}

	/** Forget a pending identity and, when nothing else references the runtime, its connection. */
	abortPendingIdentity(handle: string, serverUrl: string, agentId: string): void {
		const key = identityKey(handle, serverUrl);
		this.update((state) => {
			const identities = { ...state.identities };
			if (identities[key]?.agentId === agentId && identities[key]?.pending) delete identities[key];
			const next = { ...state, identities };
			if (referencesAgent(next, agentId)) return next;
			const connections = { ...state.connections };
			delete connections[agentId];
			return { ...next, connections };
		});
	}

	listPendingCreations(serverUrl: string): PendingCreation[] {
		return Object.values(this.read().pendingCreations).filter((pending) => pending.serverUrl === serverUrl);
	}

	/** Track a registration whose handle the browser will assign. */
	stagePendingCreation(agentId: string, serverUrl: string, approvalExpiresAt?: string): void {
		this.update((state) => ({
			...state,
			pendingCreations: {
				...state.pendingCreations,
				[agentId]: {
					...state.pendingCreations[agentId],
					agentId,
					serverUrl,
					...(approvalExpiresAt ? { approvalExpiresAt } : {}),
					createdAt: state.pendingCreations[agentId]?.createdAt ?? new Date().toISOString(),
				},
			},
		}));
	}

	/** Drop a pending creation, and its connection when nothing else references the runtime. */
	clearPendingCreation(agentId: string, dropConnection: boolean): void {
		this.update((state) => {
			const pendingCreations = { ...state.pendingCreations };
			delete pendingCreations[agentId];
			const next = { ...state, pendingCreations };
			if (!dropConnection || referencesAgent(next, agentId)) return next;
			const connections = { ...state.connections };
			delete connections[agentId];
			return { ...next, connections };
		});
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
			if (parsed.version !== 3) {
				throw new Error(
					`unsupported version ${String(parsed.version)}; delete ${dirname(this.file)} and log in again`,
				);
			}
			return {
				version: 3,
				host: parsed.host ?? null,
				connections: parsed.connections ?? {},
				providers: parsed.providers ?? {},
				identities: parsed.identities ?? {},
				pendingCreations: parsed.pendingCreations ?? {},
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
