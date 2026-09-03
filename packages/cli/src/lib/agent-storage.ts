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
	createdAt: string;
	updatedAt: string;
};

export type IdentityDetails = Pick<IdentityRecord, "profileId" | "name" | "kind" | "swarms">;

type AgentState = {
	version: 3;
	host: HostIdentity | null;
	connections: Record<string, AgentConnection>;
	providers: Record<string, ProviderConfig>;
	identities: Record<string, IdentityRecord>;
	updatedAt: string;
};

function emptyState(): AgentState {
	return {
		version: 3,
		host: null,
		connections: {},
		providers: {},
		identities: {},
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

export class FileAgentStorage implements Storage {
	readonly file: string;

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
		this.update((state) => ({
			...state,
			connections: { ...state.connections, [agentId]: connection },
		}));
	}

	/** Remove a connection and every identity that pointed at it. */
	async deleteAgentConnection(agentId: string): Promise<void> {
		this.update((state) => {
			const connections = { ...state.connections };
			delete connections[agentId];
			const identities = Object.fromEntries(
				Object.entries(state.identities).filter(([, identity]) => identity.agentId !== agentId),
			);
			return { ...state, connections, identities };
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

	/** Bind a handle to credentials, keeping whatever profile details were already known. */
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
			return { ...state, identities: { ...state.identities, [key]: written } };
		});
		if (!written) throw new Error("Unable to write identity");
		return written;
	}

	/** Commit an approved connection and its discoverable handle in one file update. */
	setAuthorizedIdentity(
		handle: string,
		serverUrl: string,
		connection: AgentConnection,
		details: IdentityDetails = {},
	): IdentityRecord {
		const key = identityKey(handle, serverUrl);
		const now = new Date().toISOString();
		let written: IdentityRecord | undefined;
		this.update((state) => {
			const previous = state.identities[key];
			written = {
				...previous,
				...details,
				agentId: connection.agentId,
				serverUrl,
				handle,
				createdAt: previous?.createdAt ?? now,
				updatedAt: now,
			};
			return {
				...state,
				connections: { ...state.connections, [connection.agentId]: connection },
				identities: { ...state.identities, [key]: written },
			};
		});
		if (!written) throw new Error("Unable to write authorized identity");
		return written;
	}

	deleteIdentity(handle: string, serverUrl: string): void {
		const key = identityKey(handle, serverUrl);
		this.update((state) => {
			const identities = { ...state.identities };
			delete identities[key];
			return { ...state, identities };
		});
	}

	/** Move a saved identity after its owner's mutable username changes. */
	moveIdentity(currentHandle: string, nextHandle: string, serverUrl: string, profileId: string): IdentityRecord {
		const currentKey = identityKey(currentHandle, serverUrl);
		const nextKey = identityKey(nextHandle, serverUrl);
		let moved: IdentityRecord | undefined;
		this.update((state) => {
			const current = state.identities[currentKey];
			if (!current || current.profileId !== profileId) {
				throw new CliError("Saved credentials do not match the resolved agent profile.", "identity_mismatch");
			}
			const occupied = state.identities[nextKey];
			if (occupied && (occupied.agentId !== current.agentId || occupied.profileId !== profileId)) {
				throw new CliError(`Another saved identity already uses ${nextHandle}.`, "identity_conflict");
			}
			const identities = { ...state.identities };
			delete identities[currentKey];
			moved = { ...current, handle: nextHandle, updatedAt: new Date().toISOString() };
			identities[nextKey] = moved;
			return { ...state, identities };
		});
		if (!moved) throw new Error("Unable to move identity");
		return moved;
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

/**
 * One authorization attempt's view of the store. Host and provider state are
 * shared with the file, but the connection the SDK writes during registration
 * and approval stays in memory. The caller copies it to the file once the
 * profile resolves, so a failed or interrupted attempt leaves no private key
 * behind and cannot touch a connection another attempt wrote.
 */
export class AttemptStorage extends FileAgentStorage {
	private readonly connections = new Map<string, AgentConnection>();

	override async getAgentConnection(agentId: string): Promise<AgentConnection | null> {
		return this.connections.get(agentId) ?? null;
	}

	override async setAgentConnection(agentId: string, connection: AgentConnection): Promise<void> {
		this.connections.set(agentId, connection);
	}

	override async deleteAgentConnection(agentId: string): Promise<void> {
		this.connections.delete(agentId);
	}

	override async listAgentConnections(): Promise<AgentConnection[]> {
		return [...this.connections.values()];
	}
}
