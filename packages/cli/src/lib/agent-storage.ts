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
	type ApprovalInfo,
	generateKeypair,
	type HostIdentity,
	type ProviderConfig,
	type Storage,
} from "@auth/agent";
import { z } from "zod";
import type { AgentTarget } from "@/lib/identity";
import { CliError } from "@/lib/json-output";
import {
	initialPreference,
	normalizeSelection,
	parsePreference,
	preferenceKey,
	type DeliveryPreference,
	type PreferenceChange,
	type PreferenceTarget,
} from "./delivery/subscription";
import type { AgentSharing, DirectorySharing } from "./directory-sharing";
import { parseNativeAttachment, type NativeAttachment } from "./hooks/attachment";
import { acquireProcessLease } from "./process-lease";
import { resolveSessionContext, type SessionAssignment } from "./session-context";

export type SessionBinding = {
	assignmentRevision?: string;
	agentId: string;
	serverUrl: string;
	handle?: string;
	profileId?: string;
	name?: string;
	kind?: "persistent" | "ephemeral";
	approvalExpiresAt?: string;
	updatedAt: string;
};

export type IdentityRecord = Required<Pick<SessionBinding, "agentId" | "serverUrl" | "handle" | "updatedAt">> &
	Pick<SessionBinding, "name" | "kind" | "profileId" | "assignmentRevision">;

type SessionOptions = {
	approvalExpiresAt?: string;
};

type PendingRegistrationBinding = SessionBinding;

export type ProvisioningAttempt = {
	sharing?: AgentSharing;
	name: string;
	username: string;
	phase: "ready" | "registering" | "complete" | "cancelled";
	agentId?: string;
	approval?: { info: ApprovalInfo; expiresAt: string };
	identities: IdentityRecord[];
};

export type StartupRecord = {
	directory?: DirectorySharing;
	sharingQuestionOffered?: boolean;
	version: 1;
	contextKey: string;
	serverUrl: string;
	attemptId: string;
	phase: "reserved" | "provisioned" | "selected";
	expectedRevision: string | null;
	identity?: IdentityRecord;
	assignmentRevision?: string;
	connection?: { registration: string; generation: string };
};

type AgentState = {
	deliveryPreferences: Record<string, DeliveryPreference>;
	nativeAttachments: Record<string, NativeAttachment>;
	startups: Record<string, StartupRecord>;
	version: 2;
	assignments: Record<string, SessionAssignment>;
	host: HostIdentity | null;
	connections: Record<string, AgentConnection>;
	providers: Record<string, ProviderConfig>;
	sessions: Record<string, SessionBinding>;
	registrations: Record<string, PendingRegistrationBinding>;
	provisioning: Record<string, ProvisioningAttempt>;
	updatedAt: string;
};

function emptyState(): AgentState {
	return {
		version: 2,
		deliveryPreferences: {},
		nativeAttachments: {},
		assignments: {},
		startups: {},
		host: null,
		connections: {},
		providers: {},
		sessions: {},
		registrations: {},
		provisioning: {},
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

export function resolveSessionKey(explicit?: string) {
	try {
		const context = resolveSessionContext(explicit);

		return { key: context.key, source: context.harness === "standalone" ? context.source : context.harness };
	} catch (error) {
		// Preserve the existing unassigned provisioning workflow, never an implicit agent-use assignment.
		if (error instanceof CliError && error.code === "session_context_required")
			return { key: "default", source: "default" };
		throw error;
	}
}

function assertContextNotReserved(provisioning: Record<string, ProvisioningAttempt>, contextKey: string) {
	for (const [key, attempt] of Object.entries(provisioning)) {
		if (attempt.phase === "cancelled" || !key.startsWith("server-session:")) continue;

		const [, reservedContext] = z
			.tuple([z.string(), z.string()])
			.parse(JSON.parse(key.slice("server-session:".length)));

		if (reservedContext === contextKey)
			throw new CliError(
				"This session is reserved for agent provisioning. Use a separate session context for a changeable selection.",
				"assigned_provisioning_session",
			);
	}
}

/** Stable, collision-safe index for one harness identity at one server origin. */
export function sessionBindingKey(sessionKey: string, serverUrl: string): string {
	return `server-session:${JSON.stringify([serverUrl, sessionKey])}`;
}

/** Hold one registration/approval workflow per server and harness session. */
export function acquireLoginLease(sessionKey: string, serverUrl: string): () => void {
	const root = join(configDir(), "agent-auth-v2");
	mkdirSync(root, { recursive: true, mode: 0o700 });
	const digest = createHash("sha256").update(`${serverUrl}\n${sessionKey}`).digest("hex");
	const lease = join(root, `login-${digest}.lock`);

	return acquireProcessLease(
		lease,
		new CliError("A login is already in progress for this credential store.", "login_in_progress"),
		15 * 60 * 1000,
	);
}

function isFileSystemError(cause: unknown, code: string): boolean {
	return cause instanceof Error && "code" in cause && cause.code === code;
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
	private provisioningTarget?: { key: string; serverUrl: string };

	constructor(
		file = agentStateFile(),
		private readonly options: { readOnly?: boolean } = {},
	) {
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
		this.update((state) => {
			const next = { ...state, connections: { ...state.connections, [agentId]: connection } };
			const target = this.provisioningTarget;
			const attempt = target ? state.provisioning[target.key] : undefined;

			if (target && attempt?.phase === "registering" && (!attempt.agentId || attempt.agentId === agentId)) {
				next.provisioning = { ...state.provisioning, [target.key]: { ...attempt, agentId } };
				next.registrations = {
					...state.registrations,
					[target.key]: { agentId, serverUrl: target.serverUrl, updatedAt: new Date().toISOString() },
				};
			}

			return next;
		});
	}

	trackProvisioning(sessionKey: string, serverUrl: string): void {
		this.provisioningTarget = { key: sessionBindingKey(sessionKey, serverUrl), serverUrl };
	}

	findProvisioningForRuntime(agentId: string, serverUrl: string): string | null {
		for (const [key, attempt] of Object.entries(this.read().provisioning)) {
			if (attempt.agentId !== agentId || attempt.phase === "cancelled" || !key.startsWith("server-session:"))
				continue;

			const [origin, context] = z
				.tuple([z.string(), z.string()])
				.parse(JSON.parse(key.slice("server-session:".length)));

			if (origin === serverUrl) return context;
		}

		return null;
	}

	getProvisioning(sessionKey: string, serverUrl: string): ProvisioningAttempt | null {
		return this.read().provisioning[sessionBindingKey(sessionKey, serverUrl)] ?? null;
	}

	setProvisioning(sessionKey: string, serverUrl: string, attempt: ProvisioningAttempt): void {
		const key = sessionBindingKey(sessionKey, serverUrl);
		this.update((state) => ({ ...state, provisioning: { ...state.provisioning, [key]: attempt } }));
	}

	/** Atomically forget a revoked attempt without leaving an unrecoverable partial cleanup. */
	cancelProvisioning(sessionKey: string, serverUrl: string): void {
		const key = sessionBindingKey(sessionKey, serverUrl);
		this.update((state) => {
			const attempt = state.provisioning[key];

			if (!attempt) throw new CliError("No provisioning attempt is saved.", "unknown_provisioning_session");
			const connections = { ...state.connections };
			const registrations = { ...state.registrations };

			if (attempt.agentId) delete connections[attempt.agentId];
			delete registrations[key];

			const sessions = Object.fromEntries(
				Object.entries(state.sessions).filter(([, binding]) => binding.agentId !== attempt.agentId),
			);

			return {
				...state,
				connections,
				registrations,
				sessions,
				provisioning: { ...state.provisioning, [key]: { ...attempt, phase: "cancelled" } },
			};
		});
	}

	async deleteAgentConnection(agentId: string): Promise<void> {
		this.update((state) => {
			const connections = { ...state.connections };
			delete connections[agentId];

			const sessions = Object.fromEntries(
				Object.entries(state.sessions).filter(([, binding]) => binding.agentId !== agentId),
			);

			const provisioning = { ...state.provisioning };

			for (const [key, attempt] of Object.entries(provisioning)) {
				if (attempt.agentId === agentId && attempt.phase === "complete")
					provisioning[key] = { ...attempt, phase: "cancelled" };
			}

			return { ...state, connections, sessions, provisioning };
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

	hasContextBinding(contextKey: string): boolean {
		return hasContextBinding(this.read().sessions, contextKey);
	}

	getNativeAttachment(contextKey: string): NativeAttachment | null {
		const record = this.read().nativeAttachments[contextKey];

		return record ? parseNativeAttachment(record, contextKey) : null;
	}

	setNativeAttachment(record: NativeAttachment): void {
		this.update((state) => {
			assertAssignmentCurrent(state, { key: record.contextKey, revision: record.assignmentRevision });

			return { ...state, nativeAttachments: { ...state.nativeAttachments, [record.contextKey]: record } };
		});
	}

	getDeliveryPreference(target: PreferenceTarget): DeliveryPreference | null {
		const saved = this.read().deliveryPreferences[preferenceKey(target)];

		if (!saved) return null;
		const parsed = parsePreference(saved);

		if (preferenceKey(parsed) !== preferenceKey(target))
			throw new CliError("Saved delivery selection belongs to another context.", "invalid_delivery_preference");

		return parsed;
	}

	initializeDeliveryPreference(
		target: PreferenceTarget,
		kind: "ephemeral" | "persistent",
		assignmentRevision: string,
	) {
		let result = initialPreference(target, kind);
		this.update((state) => {
			assertPreferenceAssignment(state, target, assignmentRevision);
			const key = preferenceKey(target);
			const saved = state.deliveryPreferences[key];
			result = saved ? parsePreference(saved) : result;

			if (preferenceKey(result) !== key)
				throw new CliError("Saved delivery selection is mismatched.", "invalid_delivery_preference");

			return saved ? state : { ...state, deliveryPreferences: { ...state.deliveryPreferences, [key]: result } };
		});

		return result;
	}

	updateDeliveryPreference(
		target: PreferenceTarget,
		assignmentRevision: string,
		revision: string,
		change: PreferenceChange,
	) {
		let result: DeliveryPreference | undefined;
		const normalized = { ...change, selection: normalizeSelection(change.selection) };
		this.update((state) => {
			const key = preferenceKey(target);
			const saved = preferenceForUpdate(state, target, assignmentRevision, revision);

			const same =
				JSON.stringify(saved.selection) === JSON.stringify(normalized.selection) &&
				saved.paused === normalized.paused &&
				saved.questionOffered === normalized.questionOffered;

			result = same ? saved : parsePreference({ ...saved, ...normalized, revision: crypto.randomUUID() });

			return same ? state : { ...state, deliveryPreferences: { ...state.deliveryPreferences, [key]: result } };
		});

		if (!result) throw new CliError("Delivery selection was not saved.", "preference_changed");

		return result;
	}

	getStartup(contextKey: string): StartupRecord | null {
		return this.read().startups[contextKey] ?? null;
	}

	/** Commit all questions returned by one verified startup in the same durable write. */
	offerStartupQuestions(
		target: PreferenceTarget,
		assignmentRevision: string,
		offers: { sharing: boolean; deliveryRevision?: string },
	) {
		if (!offers.sharing && offers.deliveryRevision === undefined) return;
		let preference: DeliveryPreference | undefined;
		this.update((state) => {
			assertPreferenceAssignment(state, target, assignmentRevision);
			const record = state.startups[target.contextKey];

			if (!record || record.assignmentRevision !== assignmentRevision || record.serverUrl !== target.serverUrl)
				throw new CliError("Startup selection changed.", "assignment_changed");

			if (offers.deliveryRevision !== undefined) {
				const saved = preferenceForUpdate(state, target, assignmentRevision, offers.deliveryRevision);
				preference = saved.questionOffered
					? saved
					: { ...saved, questionOffered: true, revision: crypto.randomUUID() };
			}

			return {
				...state,
				startups: offers.sharing
					? { ...state.startups, [target.contextKey]: { ...record, sharingQuestionOffered: true } }
					: state.startups,
				deliveryPreferences: preference
					? { ...state.deliveryPreferences, [preferenceKey(target)]: preference }
					: state.deliveryPreferences,
			};
		});

		return preference;
	}

	/** Reserve the recovery attempt and its native owner in the same durable write. */
	reserveStartup(record: StartupRecord, attempt: ProvisioningAttempt): StartupRecord {
		let reserved = record;
		this.update((state) => {
			const existing = state.startups[record.contextKey];

			if (existing) {
				reserved = existing;

				return state;
			}

			assertAssignmentCurrent(state, { key: record.contextKey, revision: record.expectedRevision });
			assertNoContextBinding(state.sessions, record.contextKey);

			return {
				...state,
				startups: { ...state.startups, [record.contextKey]: record },
				provisioning: {
					...state.provisioning,
					[sessionBindingKey(`explicit:${record.attemptId}`, record.serverUrl)]: attempt,
				},
			};
		});

		return reserved;
	}

	setStartupConnection(
		contextKey: string,
		revision: string | null,
		connection: NonNullable<StartupRecord["connection"]>,
	): void {
		this.update((state) => {
			assertAssignmentCurrent(state, { key: contextKey, revision });
			const record = state.startups[contextKey];

			if (!record || (record.assignmentRevision ?? record.expectedRevision) !== revision)
				throw new CliError("Startup selection changed.", "assignment_changed");

			return { ...state, startups: { ...state.startups, [contextKey]: { ...record, connection } } };
		});
	}

	getAssignment(contextKey: string): SessionAssignment | null {
		return this.read().assignments[contextKey] ?? null;
	}

	clearAssignment(contextKey: string, expectedRevision: string | null): SessionAssignment {
		let cleared: SessionAssignment | undefined;
		this.update((state) => {
			assertContextNotReserved(state.provisioning, contextKey);
			const current = state.assignments[contextKey];

			if ((current?.revision ?? null) !== expectedRevision)
				throw new CliError("Session assignment changed. Retry agent unuse.", "assignment_changed");
			cleared = current?.cleared
				? current
				: {
						contextKey,
						serverUrl: "",
						identityId: "",
						runtimeId: "",
						handle: "",
						revision: crypto.randomUUID(),
						cleared: true,
					};

			return { ...state, assignments: { ...state.assignments, [contextKey]: cleared } };
		});

		if (!cleared) throw new CliError("Session selection was not cleared.", "assignment_changed");

		return cleared;
	}

	/** Commit identity selection atomically with credential and assignment revision checks. */
	assignSession(
		contextKey: string,
		expectedRevision: string | null,
		identity: IdentityRecord,
		startupAttempt?: string,
	): SessionAssignment {
		let selected: SessionAssignment | undefined;
		this.update((state) => {
			assertContextNotReserved(state.provisioning, contextKey);
			const current = state.assignments[contextKey];

			if ((current?.revision ?? null) !== expectedRevision)
				throw new CliError("Session assignment changed during selection. Retry agent use.", "assignment_changed");
			const saved = state.sessions[sessionBindingKey(`identity:${identity.handle}`, identity.serverUrl)];

			if (
				!identity.profileId ||
				!sameAssignment(saved, identity) ||
				saved?.profileId !== identity.profileId ||
				!state.connections[identity.agentId]
			)
				throw new CliError(
					"Selected credentials changed. Authorize the identity and retry agent use.",
					"identity_mismatch",
				);

			if (
				!current?.cleared &&
				current?.serverUrl === identity.serverUrl &&
				current.identityId === identity.profileId &&
				current.runtimeId === identity.agentId
			) {
				selected = { ...current, handle: identity.handle };
			} else {
				selected = {
					contextKey,
					serverUrl: identity.serverUrl,
					identityId: identity.profileId,
					runtimeId: identity.agentId,
					handle: identity.handle,
					revision: crypto.randomUUID(),
				};
			}

			const startups = { ...state.startups };

			if (startupAttempt) {
				assertNoContextBinding(state.sessions, contextKey);
				const record = startups[contextKey];

				if (!record || record.attemptId !== startupAttempt)
					throw new CliError("Startup attempt changed.", "assignment_changed");
				startups[contextKey] = { ...record, phase: "selected", identity, assignmentRevision: selected.revision };
			}

			return { ...state, startups, assignments: { ...state.assignments, [contextKey]: selected } };
		});

		if (!selected) throw new CliError("Session assignment was not saved.", "assignment_changed");

		return selected;
	}

	assertAssignmentCurrent(context?: { key: string; revision: string | null }): void {
		assertAssignmentCurrent(this.read(), context);
	}

	/** Recheck after network lookup and before a long-lived runtime performs another operation. */
	assertSelectionCurrent(
		target: AgentTarget,
		serverUrl: string,
		expected: SessionBinding,
		context?: { key: string; revision: string | null },
	): void {
		const state = this.read();
		assertAssignmentCurrent(state, context);
		const current = state.sessions[sessionBindingKey(target.key, serverUrl)];

		if (!sameAssignment(current, expected) || !state.connections[expected.agentId])
			throw new CliError(
				"Selected credentials changed. Select the current identity and retry.",
				"identity_mismatch",
			);
	}

	/** Inspect an early-v2 binding without filtering its origin or migrating it. */
	getLegacySession(sessionKey: string): SessionBinding | null {
		return this.read().sessions[sessionKey] ?? null;
	}

	getSession(sessionKey: string, serverUrl: string): SessionBinding | null {
		const storageKey = sessionBindingKey(sessionKey, serverUrl);
		const sessions = this.read().sessions;
		const binding = sessions[storageKey];

		if (binding?.serverUrl === serverUrl) return binding;

		// Early v2 stores keyed only by the harness session. Migrate a matching
		// entry under the update lock without overwriting a concurrent winner.
		if (sessions[sessionKey]?.serverUrl !== serverUrl) return null;

		if (this.options.readOnly) return sessions[sessionKey] ?? null;
		let migrated: SessionBinding | null = null;
		this.update((state) => {
			const current = state.sessions[storageKey];

			if (current?.serverUrl === serverUrl) {
				migrated = current;

				return state;
			}

			const legacy = state.sessions[sessionKey];

			if (legacy?.serverUrl !== serverUrl) return state;
			const next = { ...state.sessions, [storageKey]: legacy };
			delete next[sessionKey];
			migrated = legacy;

			return { ...state, sessions: next };
		});

		return migrated;
	}

	setSession(sessionKey: string, agentId: string, serverUrl: string, options: SessionOptions = {}): void {
		const storageKey = sessionBindingKey(sessionKey, serverUrl);
		this.update((state) => {
			const sessions = { ...state.sessions };

			if (sessions[sessionKey]?.serverUrl === serverUrl) delete sessions[sessionKey];
			sessions[storageKey] = {
				agentId,
				serverUrl,
				assignmentRevision: crypto.randomUUID(),
				updatedAt: new Date().toISOString(),
			};

			if (options.approvalExpiresAt) sessions[storageKey].approvalExpiresAt = options.approvalExpiresAt;

			return { ...state, sessions };
		});
	}

	getIdentity(handle: string, serverUrl: string): IdentityRecord | null {
		const binding = this.getSession(`identity:${handle}`, serverUrl);

		return binding?.handle === handle ? { ...binding, handle } : null;
	}

	getBinding(target: AgentTarget, serverUrl: string): SessionBinding | null {
		return target.kind === "named-agent"
			? this.getIdentity(target.selected.handle, serverUrl)
			: this.getSession(target.key, serverUrl);
	}

	/** Do not erase a replacement saved while a network operation was in flight. */
	deleteBinding(target: AgentTarget, serverUrl: string, expectedAgentId: string): void {
		const key = sessionBindingKey(target.key, serverUrl);
		this.update((state) => {
			if (state.sessions[key]?.agentId !== expectedAgentId) return state;
			const sessions = { ...state.sessions };
			delete sessions[key];

			return { ...state, sessions };
		});
	}

	/** A completed lookup must not restore credentials cleared or replaced during the request. */
	refreshIdentity(
		target: AgentTarget,
		serverUrl: string,
		expected: SessionBinding,
		identity: Pick<IdentityRecord, "handle" | "name" | "kind" | "profileId">,
	): void {
		const key = sessionBindingKey(target.key, serverUrl);
		this.update((state) => {
			const current = state.sessions[key];

			if (!sameAssignment(current, expected) || !state.connections[expected.agentId]) {
				throw new CliError(
					"The selected credentials changed during the request. Retry the command.",
					"identity_conflict",
				);
			}

			const identityKey = sessionBindingKey(`identity:${identity.handle}`, serverUrl);
			const indexed = state.sessions[identityKey];

			if (indexed && indexed.agentId !== expected.agentId) {
				throw new CliError(
					"Another runtime is saved for this identity. Select its session explicitly.",
					"identity_conflict",
				);
			}

			const sessions = { ...state.sessions };

			for (const [alias, binding] of Object.entries(sessions)) {
				if (binding.serverUrl === serverUrl && binding.handle && binding.agentId === expected.agentId)
					delete sessions[alias];
			}

			sessions[identityKey] = {
				...identity,
				agentId: expected.agentId,
				serverUrl,
				assignmentRevision: assignmentRevision(indexed) ?? assignmentRevision(current),
				updatedAt: new Date().toISOString(),
			};
			const assignments = renamedAssignments(state.assignments, serverUrl, expected.agentId, identity);

			return { ...state, sessions, assignments };
		});
	}

	setIdentity(
		handle: string,
		agentId: string,
		serverUrl: string,
		details: Pick<IdentityRecord, "name" | "kind" | "profileId"> = {},
	): void {
		const storageKey = sessionBindingKey(`identity:${handle}`, serverUrl);
		this.update((state) => ({
			...state,
			sessions: {
				...state.sessions,
				[storageKey]: {
					agentId,
					serverUrl,
					handle,
					...details,
					assignmentRevision: crypto.randomUUID(),
					updatedAt: new Date().toISOString(),
				},
			},
		}));
	}

	listIdentities(serverUrl: string): IdentityRecord[] {
		return Object.values(this.read().sessions)
			.filter(
				(binding): binding is IdentityRecord => binding.serverUrl === serverUrl && binding.handle !== undefined,
			)
			.sort((a, b) => a.handle.localeCompare(b.handle));
	}

	deleteIdentity(handle: string, serverUrl: string): void {
		this.deleteSession(`identity:${handle}`, serverUrl);
	}

	getRegistration(sessionKey: string, serverUrl: string): PendingRegistrationBinding | null {
		return this.read().registrations[sessionBindingKey(sessionKey, serverUrl)] ?? null;
	}

	stageRegistration(sessionKey: string, agentId: string, serverUrl: string, options: SessionOptions = {}): void {
		const storageKey = sessionBindingKey(sessionKey, serverUrl);
		this.update((state) => {
			const binding: PendingRegistrationBinding = {
				agentId,
				serverUrl,
				assignmentRevision: crypto.randomUUID(),
				updatedAt: new Date().toISOString(),
			};

			if (options.approvalExpiresAt) binding.approvalExpiresAt = options.approvalExpiresAt;

			return { ...state, registrations: { ...state.registrations, [storageKey]: binding } };
		});
	}

	commitRegistration(
		sessionKey: string,
		agentId: string,
		serverUrl: string,
		expected: SessionBinding | null,
		identity?: {
			expected: IdentityRecord | null;
			value: Pick<IdentityRecord, "handle" | "name" | "kind" | "profileId">;
		},
		context?: { key: string; revision: string | null },
	): void {
		const storageKey = sessionBindingKey(sessionKey, serverUrl);
		this.update((state) => {
			assertAssignmentCurrent(state, context);
			const current = state.sessions[storageKey];

			if (!sameAssignment(current, expected)) {
				throw new CliError("The login target changed during authorization. Retry the login.", "login_conflict");
			}

			if (state.registrations[storageKey]?.agentId !== agentId || !state.connections[agentId]) {
				throw new CliError(
					"The pending registration changed during authorization. Retry the login.",
					"login_conflict",
				);
			}

			const registrations = { ...state.registrations };
			delete registrations[storageKey];

			const sessions = {
				...state.sessions,
				[storageKey]: {
					agentId,
					serverUrl,
					assignmentRevision: crypto.randomUUID(),
					updatedAt: new Date().toISOString(),
				},
			};

			if (identity) {
				const identityKey = sessionBindingKey(`identity:${identity.value.handle}`, serverUrl);

				// Different harness targets still share this index. Compare against the
				// snapshot taken before registration, not a fresh post-network lookup.
				if (!sameAssignment(state.sessions[identityKey], identity.expected)) {
					throw new CliError(
						"The named identity changed during authorization. Retry the login.",
						"login_conflict",
					);
				}

				sessions[identityKey] = {
					...identity.value,
					agentId,
					serverUrl,
					assignmentRevision: crypto.randomUUID(),
					updatedAt: new Date().toISOString(),
				};
			}

			if (sessions[sessionKey]?.serverUrl === serverUrl) delete sessions[sessionKey];
			const provisioning = { ...state.provisioning };
			const attempt = provisioning[storageKey];

			if (attempt?.agentId === agentId) provisioning[storageKey] = { ...attempt, phase: "complete" };
			const startups = provisionedStartups(state.startups, sessionKey, serverUrl, sessions, identity?.value.handle);

			return { ...state, startups, registrations, sessions, provisioning };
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

	private read(): AgentState {
		if (!existsSync(this.file)) return emptyState();

		try {
			const file = lstatSync(this.file);

			if (file.isSymbolicLink() || !file.isFile()) throw new Error("credential path is not a regular file");

			if (process.getuid !== undefined && file.uid !== process.getuid()) {
				throw new Error("credential file is owned by another user");
			}

			if (!this.options.readOnly) chmodSync(this.file, 0o600);
			// SAFETY: This private store is serialized from AgentState by writeStateFile.
			// The owner/file checks above and version gate below select that format; normalizeState fills legacy omissions.
			const parsed = JSON.parse(readFileSync(this.file, "utf8")) as Partial<AgentState>;

			if (parsed.version !== 2) throw new Error("unsupported version");

			return normalizeState(parsed);
		} catch (error) {
			throw new CliError(`Agent credential store is invalid: ${this.file}`, "invalid_credential_store", undefined, {
				cause: error instanceof Error ? error.message : String(error),
			});
		}
	}

	private update(change: (state: AgentState) => AgentState): void {
		if (this.options.readOnly)
			throw new CliError("Credential inspection cannot modify the store.", "read_only_storage");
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

function normalizeState(parsed: Partial<AgentState>): AgentState {
	return {
		version: 2,
		deliveryPreferences: parsed.deliveryPreferences ?? {},
		nativeAttachments: parsed.nativeAttachments ?? {},
		assignments: parsed.assignments ?? {},
		startups: parsed.startups ?? {},
		host: parsed.host ?? null,
		connections: parsed.connections ?? {},
		providers: parsed.providers ?? {},
		sessions: parsed.sessions ?? {},
		registrations: parsed.registrations ?? {},
		provisioning: parsed.provisioning ?? {},
		updatedAt: parsed.updatedAt ?? new Date(0).toISOString(),
	};
}

function assignmentRevision(binding: SessionBinding | null | undefined): string | undefined {
	return binding?.assignmentRevision ?? binding?.updatedAt;
}

function sameAssignment(a: SessionBinding | null | undefined, b: SessionBinding | null | undefined): boolean {
	return a?.agentId === b?.agentId && assignmentRevision(a) === assignmentRevision(b);
}

function assertAssignmentCurrent(
	state: { assignments: Record<string, SessionAssignment> },
	context?: { key: string; revision: string | null },
): void {
	if (context && (state.assignments[context.key]?.revision ?? null) !== context.revision)
		throw new CliError("Session assignment changed. Select the current identity and retry.", "assignment_changed");
}

function renamedAssignments(
	current: Record<string, SessionAssignment>,
	serverUrl: string,
	runtimeId: string,
	identity: Pick<IdentityRecord, "handle" | "profileId">,
): Record<string, SessionAssignment> {
	return Object.fromEntries(
		Object.entries(current).map(([key, assignment]) => [
			key,
			assignment.serverUrl === serverUrl &&
			assignment.identityId === identity.profileId &&
			assignment.runtimeId === runtimeId
				? { ...assignment, handle: identity.handle }
				: assignment,
		]),
	);
}

function provisionedStartups(
	startups: AgentState["startups"],
	sessionKey: string,
	serverUrl: string,
	sessions: AgentState["sessions"],
	handle?: string,
): AgentState["startups"] {
	if (!handle) return startups;
	const binding = sessions[sessionBindingKey(`identity:${handle}`, serverUrl)];

	if (!binding || binding.handle !== handle)
		throw new CliError("Provisioned identity is missing.", "invalid_credential_store");
	const identity = { ...binding, handle };

	return Object.fromEntries(
		Object.entries(startups).map(([key, record]) => [
			key,
			`explicit:${record.attemptId}` === sessionKey && record.serverUrl === serverUrl
				? { ...record, phase: "provisioned", identity }
				: record,
		]),
	);
}

function hasContextBinding(sessions: AgentState["sessions"], contextKey: string) {
	return Object.keys(sessions).some(
		(key) =>
			key === contextKey ||
			(key.startsWith("server-session:") &&
				z.tuple([z.string(), z.string()]).parse(JSON.parse(key.slice("server-session:".length)))[1] === contextKey),
	);
}

function assertNoContextBinding(sessions: AgentState["sessions"], contextKey: string) {
	if (hasContextBinding(sessions, contextKey))
		throw new CliError("An independent identity is already bound to this thread.", "startup_selection_exists");
}

function preferenceForUpdate(
	state: AgentState,
	target: PreferenceTarget,
	assignmentRevision: string,
	revision: string,
) {
	assertPreferenceAssignment(state, target, assignmentRevision);
	const key = preferenceKey(target);
	const saved = parsePreference(state.deliveryPreferences[key]);

	if (preferenceKey(saved) !== key || saved.revision !== revision)
		throw new CliError(
			"Delivery selection changed. Read its current state before updating it.",
			"preference_changed",
		);

	return saved;
}

function assertPreferenceAssignment(state: AgentState, target: PreferenceTarget, revision: string) {
	assertAssignmentCurrent(state, { key: target.contextKey, revision });
	const assignment = state.assignments[target.contextKey];

	if (assignment?.cleared || assignment?.identityId !== target.profileId || assignment.serverUrl !== target.serverUrl)
		throw new CliError("Delivery selection no longer matches this thread.", "assignment_changed");
}
