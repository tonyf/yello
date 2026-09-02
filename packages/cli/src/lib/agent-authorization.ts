import { AgentAuthSDKError, type ApprovalInfo } from "@auth/agent";
import { persistentAgentBindingMessage } from "@yellobook/server/username";
import type { AgentHandle } from "@/lib/agent-identity";
import { revokeRemote } from "@/lib/agent-revocation";
import type { FileAgentStorage, IdentityDetails, IdentityRecord } from "@/lib/agent-storage";
import { type AgentSelf, YelloApi } from "@/lib/api";
import { bold, cyan, dim, green } from "@/lib/format";
import { bootstrapPrivateAgent, prepareAgentHost } from "@/lib/human-agent-bootstrap";
import { CliError, event, printDocument, success } from "@/lib/json-output";
import { preflightLoginCapabilities } from "@/lib/login-capabilities";
import { createAgentAuthClient, defaultRuntimeName, openUrl, WORKFLOW_CAPABILITIES } from "@/lib/runtime";

const defaultCapabilities = new Set<string>(WORKFLOW_CAPABILITIES);

export function resolveCapabilities(values: string[] | undefined): string[] {
	if (!values?.length) return [...WORKFLOW_CAPABILITIES];
	const capabilities = values.flatMap((value) => value.split(/[\s,]+/)).filter(Boolean);
	return [...new Set(["profile:read", ...capabilities])];
}

export function hasExactDefaultCapabilities(capabilities: readonly string[]): boolean {
	return (
		capabilities.length === WORKFLOW_CAPABILITIES.length &&
		capabilities.every((capability) => defaultCapabilities.has(capability))
	);
}

/**
 * What the authorization should produce.
 *
 * - `create`: a new ephemeral agent. The server assigns the username, so the
 *   handle is unknown until the profile resolves.
 * - `bind`: this runtime bound to an existing persistent agent named by handle.
 */
export type AuthorizationTarget =
	| { mode: "create"; name: string; swarm?: { id: string; role: string } }
	| { mode: "bind"; handle: AgentHandle };

export type AuthorizationOptions = {
	/** Command name for result and event documents. */
	command: string;
	serverUrl: string;
	storage: FileAgentStorage;
	capabilities: string[];
	reason?: string;
	open: boolean;
	pretty: boolean;
};

export type AuthorizedAgent = {
	/** Agent Auth runtime ID backing the credentials. */
	agentId: string;
	agent: AgentSelf;
	capabilities: string[];
	alreadyAuthorized: boolean;
};

type CapabilityGrant = { status: string; capability: string };
type PendingRegistration = { agentId: string | null };
type PendingReplacementReason = "approval_expired" | "approval_pending" | "missing_expiry";

const INVALID_SAVED_AGENT_CODES = new Set([
	"agent_not_found",
	"agent_rejected",
	"agent_revoked",
	"agent_expired",
	"agent_claimed",
]);
const TERMINAL_REGISTRATION_CODES = new Set([
	"agent_rejected",
	"agent_revoked",
	"agent_expired",
	"invalid_registration",
]);
const TERMINAL_AGENT_STATUSES = new Set(["rejected", "revoked", "expired", "claimed"]);

export function identityDetails(agent: AgentSelf): IdentityDetails {
	return {
		profileId: agent.id,
		name: agent.name,
		kind: agent.kind,
		swarms: agent.swarms.map((swarm) => ({ id: swarm.id, name: swarm.name, role: swarm.role, kind: swarm.kind })),
	};
}

async function waitForProfile(api: YelloApi): Promise<AgentSelf> {
	let lastError: unknown;
	for (let attempt = 0; attempt < 12; attempt += 1) {
		try {
			return await api.self();
		} catch (error) {
			lastError = error;
			await Bun.sleep(Math.min(1000, 100 + attempt * 100));
		}
	}
	throw lastError;
}

function activeCapabilities(grants: readonly CapabilityGrant[]): string[] {
	return grants.filter((grant) => grant.status === "active").map((grant) => grant.capability);
}

function assertRequestedCapabilities(
	requestedCapabilities: readonly string[],
	grantedCapabilities: string[],
	agentId: string,
	message: string,
): void {
	const missingCapabilities = requestedCapabilities.filter((capability) => !grantedCapabilities.includes(capability));
	if (missingCapabilities.length === 0) return;
	throw new CliError(message, "capabilities_missing", undefined, {
		missingCapabilities,
		activeCapabilities: grantedCapabilities,
		agentId,
	});
}

export function printAuthorized(options: AuthorizationOptions, result: AuthorizedAgent): void {
	const { agent, capabilities, alreadyAuthorized } = result;
	const data = {
		identity: "agent" as const,
		authorized: true,
		alreadyAuthorized,
		handle: agent.handle,
		agent,
		capabilities,
	};
	if (options.pretty) {
		const status = alreadyAuthorized ? "Already authorized" : "Authorized";
		console.log(`${green("✓")} ${status} as ${bold(agent.name)} (${agent.handle})`);
		console.log(dim(`Use --as ${agent.handle} for later commands.`));
		return;
	}
	printDocument(
		success(options.command, data, { serverUrl: options.serverUrl, agent: { id: agent.id, handle: agent.handle } }),
	);
}

function isInvalidSavedAgent(error: unknown): boolean {
	return error instanceof AgentAuthSDKError && INVALID_SAVED_AGENT_CODES.has(error.code);
}

function approvalExpiration(info: ApprovalInfo): string | undefined {
	if (!Number.isFinite(info.expires_in) || info.expires_in <= 0) return undefined;
	const expiresAt = Date.now() + info.expires_in * 1000;
	if (!Number.isFinite(expiresAt)) return undefined;
	const expiration = new Date(expiresAt);
	return Number.isNaN(expiration.getTime()) ? undefined : expiration.toISOString();
}

function pendingReplacementReason(approvalExpiresAt: string | undefined): PendingReplacementReason {
	if (!approvalExpiresAt) return "missing_expiry";
	const expiresAt = Date.parse(approvalExpiresAt);
	if (!Number.isFinite(expiresAt)) return "missing_expiry";
	return expiresAt <= Date.now() ? "approval_expired" : "approval_pending";
}

function printPendingReplacement(
	options: AuthorizationOptions,
	agentId: string,
	reason: PendingReplacementReason,
	remoteRevocation: Awaited<ReturnType<typeof revokeRemote>>,
): void {
	if (options.pretty) {
		const description = reason === "approval_pending" ? "Pending approval replaced." : "Abandoned approval cleared.";
		console.log(`${green("✓")} ${description}`);
		if (remoteRevocation.status !== "confirmed") {
			console.log(dim("Remote revocation could not be confirmed; continuing with a new approval."));
		}
		return;
	}
	printDocument(
		event(
			`${options.command}.authorization_replaced`,
			{ previousAgentId: agentId, reason, remoteRevocation },
			{ serverUrl: options.serverUrl },
		),
	);
}

/** Revoke and forget a pending registration for a known handle, reporting the replacement. */
export async function replacePendingIdentity(
	options: AuthorizationOptions,
	identity: IdentityRecord,
	reason = pendingReplacementReason(identity.pending?.approvalExpiresAt),
): Promise<void> {
	let remoteRevocation: Awaited<ReturnType<typeof revokeRemote>>;
	try {
		remoteRevocation = await revokeRemote(options.storage, identity.agentId);
	} finally {
		try {
			await options.storage.deleteAgentConnection(identity.agentId);
		} finally {
			options.storage.deleteIdentity(identity.handle, options.serverUrl);
		}
	}
	printPendingReplacement(options, identity.agentId, reason, remoteRevocation);
}

/** Revoke and forget creations whose browser approval has lapsed. */
export async function discardExpiredCreations(options: AuthorizationOptions): Promise<void> {
	const staleAfter = Date.now() - 15 * 60 * 1000;
	for (const pending of options.storage.listPendingCreations(options.serverUrl)) {
		const expiresAt = pending.approvalExpiresAt ? Date.parse(pending.approvalExpiresAt) : Number.NaN;
		const expired = Number.isFinite(expiresAt)
			? expiresAt <= Date.now()
			: Date.parse(pending.createdAt) <= staleAfter;
		if (!expired) continue;
		try {
			await revokeRemote(options.storage, pending.agentId);
		} finally {
			options.storage.clearPendingCreation(pending.agentId, true);
		}
	}
}

/** Outcome of checking saved credentials against the server. */
type SavedIdentityCheck = { reuse: true; result: AuthorizedAgent } | { reuse: false };

async function inspectSavedIdentity(
	options: AuthorizationOptions,
	handle: AgentHandle,
	identity: IdentityRecord,
): Promise<SavedIdentityCheck> {
	const auth = createAgentAuthClient(options.storage, {}, options.serverUrl);
	try {
		const status = await auth.agentStatus(identity.agentId);
		if (status.status === "pending") {
			await replacePendingIdentity(options, identity, "missing_expiry");
			return { reuse: false };
		}
		if (TERMINAL_AGENT_STATUSES.has(status.status)) {
			await options.storage.deleteAgentConnection(identity.agentId);
			return { reuse: false };
		}
		const capabilities = activeCapabilities(status.agent_capability_grants);
		assertRequestedCapabilities(
			options.capabilities,
			capabilities,
			identity.agentId,
			`The saved agent does not have every requested capability. Run \`yello --as ${handle.handle} logout\`, then authorize again to request a different grant set.`,
		);
		const agent = await resolveSavedProfile(new YelloApi(options.serverUrl, auth, identity.agentId));
		if (agent?.handle !== handle.handle) return { reuse: false };
		return { reuse: true, result: { agentId: identity.agentId, agent, capabilities, alreadyAuthorized: true } };
	} catch (error) {
		if (!isInvalidSavedAgent(error)) throw error;
		await options.storage.deleteAgentConnection(identity.agentId);
		return { reuse: false };
	} finally {
		auth.destroy();
	}
}

/** A runtime the server no longer honors for its profile resolves to null so the caller rebinds. */
async function resolveSavedProfile(api: YelloApi): Promise<AgentSelf | null> {
	try {
		return await api.self();
	} catch (error) {
		if (error instanceof CliError && (error.status === 401 || error.status === 403)) return null;
		throw error;
	}
}

/**
 * Reuse credentials already bound to a handle. Returns false when the caller
 * should authorize afresh; pending and terminal runtimes are cleared on the way.
 */
export async function reuseBoundIdentity(options: AuthorizationOptions, handle: AgentHandle): Promise<boolean> {
	const identity = options.storage.getIdentity(handle.handle, options.serverUrl);
	if (!identity) return false;
	if (identity.pending) {
		await replacePendingIdentity(options, identity);
		return false;
	}
	if (!(await options.storage.getAgentConnection(identity.agentId))) {
		options.storage.deleteIdentity(handle.handle, options.serverUrl);
		return false;
	}
	const checked = await inspectSavedIdentity(options, handle, identity);
	if (!checked.reuse) return false;
	options.storage.setIdentity(
		handle.handle,
		options.serverUrl,
		identity.agentId,
		identityDetails(checked.result.agent),
	);
	printAuthorized(options, checked.result);
	return true;
}

function verificationUrl(info: ApprovalInfo, serverUrl: string, profile?: string): string {
	const value = info.verification_uri_complete ?? info.verification_uri ?? serverUrl;
	if (!profile) return value;
	const url = new URL(value, serverUrl);
	url.searchParams.set("profile", profile);
	return url.toString();
}

function stagePending(
	options: AuthorizationOptions,
	target: AuthorizationTarget,
	agentId: string,
	approvalExpiresAt?: string,
): void {
	if (target.mode === "bind") {
		options.storage.stagePendingIdentity(target.handle.handle, options.serverUrl, agentId, approvalExpiresAt);
	} else {
		options.storage.stagePendingCreation(agentId, options.serverUrl, approvalExpiresAt);
	}
}

function approvalEventData(info: ApprovalInfo, target: AuthorizationTarget, approvalUrl: string) {
	return {
		identity: "agent" as const,
		userCode: info.user_code ?? null,
		verificationUri: info.verification_uri ?? null,
		verificationUriComplete: info.verification_uri_complete ? approvalUrl : null,
		expiresIn: info.expires_in,
		interval: info.interval,
		...(target.mode === "bind"
			? { handle: target.handle.handle, profile: target.handle.username }
			: { name: target.name }),
	};
}

function printApprovalRequired(options: AuthorizationOptions, info: ApprovalInfo, approvalUrl: string, data: unknown) {
	if (!options.pretty) {
		printDocument(event(`${options.command}.approval_required`, data, { serverUrl: options.serverUrl }));
		return;
	}
	console.log(`Open ${cyan(approvalUrl)}`);
	if (info.user_code) console.log(`Approval code: ${bold(info.user_code)}`);
	console.log(dim("Waiting for browser approval…"));
}

function approvalRequiredHandler(
	options: AuthorizationOptions,
	target: AuthorizationTarget,
	pending: PendingRegistration,
) {
	return async (info: ApprovalInfo) => {
		const registeredAgentId = options.storage.lastSetAgentId;
		if (registeredAgentId) {
			pending.agentId = registeredAgentId;
			stagePending(options, target, registeredAgentId, approvalExpiration(info));
		}
		const profile = target.mode === "bind" ? target.handle.username : undefined;
		const approvalUrl = verificationUrl(info, options.serverUrl, profile);
		printApprovalRequired(options, info, approvalUrl, approvalEventData(info, target, approvalUrl));
		if (options.open) openUrl(approvalUrl);
	};
}

function isTerminalRegistrationError(error: unknown): error is AgentAuthSDKError {
	return error instanceof AgentAuthSDKError && TERMINAL_REGISTRATION_CODES.has(error.code);
}

function cleanUpFailedRegistration(
	options: AuthorizationOptions,
	target: AuthorizationTarget,
	pending: PendingRegistration,
	error: unknown,
): void {
	const failedAgentId = error instanceof AgentAuthSDKError ? (error.agentId ?? pending.agentId) : pending.agentId;
	if (!failedAgentId || !isTerminalRegistrationError(error)) return;
	if (target.mode === "bind") {
		options.storage.abortPendingIdentity(target.handle.handle, options.serverUrl, failedAgentId);
	} else {
		options.storage.clearPendingCreation(failedAgentId, true);
	}
}

type RegisteredRuntime = {
	agentId: string;
	capabilities: string[];
	frictionless: boolean;
};

/** Discover the provider, register the runtime, and confirm the grants it received. */
async function registerRuntime(
	auth: ReturnType<typeof createAgentAuthClient>,
	options: AuthorizationOptions,
	target: AuthorizationTarget,
): Promise<RegisteredRuntime> {
	const { provider } = await preflightLoginCapabilities(auth, options.serverUrl, options.capabilities);
	const host = await options.storage.ensureHostIdentity();
	const runtimeName = target.mode === "create" ? target.name : defaultRuntimeName();
	const frictionless =
		target.mode === "create" && hasExactDefaultCapabilities(options.capabilities)
			? await prepareAgentHost({
					serverUrl: options.serverUrl,
					host,
					name: runtimeName,
					capabilities: options.capabilities,
				})
			: false;
	const connected = await auth.connectAgent({
		provider,
		mode: "delegated",
		name: runtimeName,
		capabilities: options.capabilities,
		forceApproval: !frictionless,
		...(target.mode === "bind" ? { bindingMessage: persistentAgentBindingMessage(target.handle.username) } : {}),
		...(options.reason?.trim() ? { reason: options.reason.trim() } : {}),
	});
	stagePending(options, target, connected.agentId);
	const capabilities = activeCapabilities(connected.capabilityGrants);
	assertRequestedCapabilities(
		options.capabilities,
		capabilities,
		connected.agentId,
		"The approved agent does not have every requested capability.",
	);
	return { agentId: connected.agentId, capabilities, frictionless };
}

/** Turn a registered runtime into a Yello profile, creating it when the human session vouched. */
async function resolveRegisteredProfile(
	auth: ReturnType<typeof createAgentAuthClient>,
	options: AuthorizationOptions,
	target: AuthorizationTarget,
	runtime: RegisteredRuntime,
): Promise<AgentSelf> {
	if (runtime.frictionless && target.mode === "create") {
		try {
			await bootstrapPrivateAgent(options.serverUrl, runtime.agentId, {
				name: target.name,
				...(target.swarm ? { swarm: target.swarm } : {}),
			});
		} catch (error) {
			await auth.disconnectAgent(runtime.agentId).catch(() => undefined);
			throw error;
		}
	}
	const agent = await waitForProfile(new YelloApi(options.serverUrl, auth, runtime.agentId));
	if (target.mode === "bind" && agent.handle !== target.handle.handle) {
		throw new CliError(
			`The approved runtime was bound to ${agent.handle}, not ${target.handle.handle}.`,
			"profile_mismatch",
			undefined,
			{ requested: target.handle.handle, actual: agent.handle },
		);
	}
	return agent;
}

/**
 * Register a runtime and resolve it to a Yello profile. Ephemeral creation is
 * frictionless under a human session with default capabilities; everything
 * else goes through browser approval.
 */
export async function authorizeAgent(
	options: AuthorizationOptions,
	target: AuthorizationTarget,
): Promise<AuthorizedAgent> {
	const pending: PendingRegistration = { agentId: null };
	const auth = createAgentAuthClient(
		options.storage,
		{ onApprovalRequired: approvalRequiredHandler(options, target, pending) },
		options.serverUrl,
	);
	try {
		const runtime = await registerRuntime(auth, options, target);
		pending.agentId = runtime.agentId;
		const agent = await resolveRegisteredProfile(auth, options, target, runtime);
		options.storage.setIdentity(agent.handle, options.serverUrl, runtime.agentId, identityDetails(agent));
		if (target.mode === "create") options.storage.clearPendingCreation(runtime.agentId, false);
		return { agentId: runtime.agentId, agent, capabilities: runtime.capabilities, alreadyAuthorized: false };
	} catch (error) {
		cleanUpFailedRegistration(options, target, pending, error);
		throw error;
	} finally {
		auth.destroy();
	}
}
