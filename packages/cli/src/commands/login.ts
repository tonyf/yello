import { AgentAuthSDKError, type ApprovalInfo } from "@auth/agent";
import { persistentAgentBindingMessage } from "@yellobook/server/username";
import { define } from "gunshi";
import { isAgentAuthenticationRace, waitForProfile, waitForReadiness } from "@/lib/agent-readiness";
import { revokeRemote } from "@/lib/agent-revocation";
import { acquireLoginLease, FileAgentStorage } from "@/lib/agent-storage";
import { friendlyAgentUsername, requestedAgentUsername } from "@/lib/agent-username";
import { type AgentSelf, YelloApi } from "@/lib/api";
import { bold, cyan, dim, green } from "@/lib/format";
import { bootstrapPrivateAgent, prepareAgentHost } from "@/lib/human-agent-bootstrap";
import { createHumanAuthClient, HUMAN_DEVICE_CLIENT_ID, humanAuthError, pollForHumanToken } from "@/lib/human-auth";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { type AgentTarget, assertSavedAgentIdentity, resolveAgentTarget, resolveCommandIdentity } from "@/lib/identity";
import { CliError, event, prettyArg, printDocument, success } from "@/lib/json-output";
import { preflightLoginCapabilities } from "@/lib/login-capabilities";
import { createAgentAuthClient, defaultRuntimeName, getServerUrl, openUrl, WORKFLOW_CAPABILITIES } from "@/lib/runtime";

const defaultCapabilities = new Set<string>(WORKFLOW_CAPABILITIES);

export function resolveCapabilities(values: string[] | undefined): string[] {
	if (!values?.length) return [...WORKFLOW_CAPABILITIES];
	const capabilities = values.flatMap((value) => value.split(/[\s,]+/)).filter(Boolean);
	// Management commands resolve swarm IDs and names through read endpoints.
	if (capabilities.includes("swarms:manage")) capabilities.push("swarms:read");
	return [...new Set(["profile:read", ...capabilities])];
}

export function hasExactDefaultCapabilities(capabilities: readonly string[]): boolean {
	return (
		capabilities.length === WORKFLOW_CAPABILITIES.length &&
		capabilities.every((capability) => defaultCapabilities.has(capability))
	);
}

function verificationUrl(info: ApprovalInfo, serverUrl: string, profile?: string): string {
	const value = info.verification_uri_complete ?? info.verification_uri ?? serverUrl;
	if (!profile) return value;

	if (!info.verification_uri) {
		throw new CliError("The server returned an invalid approval URL.", "invalid_approval_url");
	}

	let approvalRoute: URL;
	let url: URL;
	try {
		approvalRoute = new URL(info.verification_uri, serverUrl);
		url = new URL(value, serverUrl);
	} catch {
		throw new CliError("The server returned an invalid approval URL.", "invalid_approval_url");
	}
	if (
		(approvalRoute.protocol !== "https:" && approvalRoute.protocol !== "http:") ||
		url.origin !== approvalRoute.origin ||
		url.pathname !== approvalRoute.pathname
	) {
		throw new CliError("The server returned an invalid approval URL.", "invalid_approval_url");
	}

	url.searchParams.set("profile", profile);
	return url.toString();
}

export type LoginFlags = {
	agent: boolean;
	name?: string;
	username?: string;
	capability?: string[];
	reason?: string;
	session?: string;
	headless: boolean;
	open: boolean;
	pretty: boolean;
};

type LoginContext = {
	nonInteractive?: boolean;
	preserveAssignment?: boolean;
	command: string;
	emit: boolean;
	target: AgentTarget;
	flags: LoginFlags & { profile?: string };
	serverUrl: string;
	storage: FileAgentStorage;
	capabilities: string[];
	requireFrictionless: boolean;
};

export type AgentLoginResult = {
	identity: "agent";
	authorized: true;
	alreadyAuthorized: boolean;
	handle: string;
	session: {
		source: string;
		requiredEnvironment?: { YELLO_AGENT_SESSION: string };
	};
	agent: AgentSelf;
	capabilities: string[];
};

type CapabilityGrant = {
	status: string;
	capability: string;
};

type PendingRegistration = {
	agentId: string | null;
};

type SavedLogin = NonNullable<ReturnType<FileAgentStorage["getSession"]>>;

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

function assertNamedIdentity(context: LoginContext, agent: AgentSelf): void {
	if (context.target.kind !== "named-agent" || agent.handle === context.target.selected.handle) return;
	throw new CliError(
		`Saved or approved credentials resolve to ${agent.handle}, not ${context.target.selected.handle}.`,
		"identity_mismatch",
	);
}

function namedAuthorizationRequired(context: LoginContext): CliError {
	const handle = context.target.kind === "named-agent" ? context.target.selected.handle : "this agent";
	return new CliError(
		`No usable credentials are saved for ${handle}. For an ephemeral agent, create a new identity with yello agent create or yello login --agent in a new session.`,
		"agent_authorization_required",
	);
}

function printAuthorized(
	context: LoginContext,
	agent: AgentSelf,
	grantedCapabilities: string[],
	alreadyAuthorized: boolean,
): AgentLoginResult {
	const { flags, serverUrl } = context;
	const data: AgentLoginResult = {
		identity: "agent" as const,
		authorized: true,
		alreadyAuthorized,
		handle: agent.handle,
		session: {
			source: context.target.source,
			...(flags.session && context.target.kind === "agent-session"
				? { requiredEnvironment: { YELLO_AGENT_SESSION: flags.session } }
				: {}),
		},
		agent,
		capabilities: grantedCapabilities,
	};
	if (!context.emit) return data;
	if (flags.pretty) {
		const status = alreadyAuthorized ? "Already authorized" : "Authorized";
		console.log(`${green("✓")} ${status} as ${bold(agent.name)} (${agent.username})`);
		if (flags.session && context.target.kind === "agent-session")
			console.log(`For later commands: export YELLO_AGENT_SESSION=${flags.session}`);
		return data;
	}
	printDocument(success(context.command, data, { serverUrl, agentId: agent.id }));
	return data;
}

function isInvalidSavedAgent(error: unknown): boolean {
	return error instanceof AgentAuthSDKError && INVALID_SAVED_AGENT_CODES.has(error.code);
}

function isUnauthorizedProfileLookup(error: unknown): error is CliError {
	return error instanceof CliError && (error.status === 401 || error.status === 403);
}

function approvalExpiration(info: ApprovalInfo): string | undefined {
	if (!Number.isFinite(info.expires_in) || info.expires_in <= 0) return undefined;
	const expiresAt = Date.now() + info.expires_in * 1000;
	if (!Number.isFinite(expiresAt)) return undefined;
	const expiration = new Date(expiresAt);
	return Number.isNaN(expiration.getTime()) ? undefined : expiration.toISOString();
}

function pendingReplacementReason(binding: SavedLogin): PendingReplacementReason {
	if (!binding.approvalExpiresAt) return "missing_expiry";
	const expiresAt = Date.parse(binding.approvalExpiresAt);
	if (!Number.isFinite(expiresAt)) return "missing_expiry";
	return expiresAt <= Date.now() ? "approval_expired" : "approval_pending";
}

function printPendingReplacement(
	context: LoginContext,
	agentId: string,
	reason: PendingReplacementReason,
	remoteRevocation: Awaited<ReturnType<typeof revokeRemote>>,
): void {
	if (!context.emit) return;
	if (context.flags.pretty) {
		const description = reason === "approval_pending" ? "Pending approval replaced." : "Abandoned approval cleared.";
		console.log(`${green("✓")} ${description}`);
		if (remoteRevocation.status !== "confirmed") {
			console.log(dim("Remote revocation could not be confirmed; continuing with a new approval."));
		}
		return;
	}
	printDocument(
		event(
			"login.authorization_replaced",
			{ previousAgentId: agentId, reason, remoteRevocation },
			{ serverUrl: context.serverUrl, agentId },
		),
	);
}

async function replacePendingLogin(
	context: LoginContext,
	agentId: string,
	reason: PendingReplacementReason,
): Promise<void> {
	let remoteRevocation: Awaited<ReturnType<typeof revokeRemote>>;
	try {
		remoteRevocation = await revokeRemote(context.storage, agentId);
	} finally {
		try {
			await context.storage.deleteAgentConnection(agentId);
		} finally {
			context.storage.deleteBinding(context.target, context.serverUrl, agentId);
		}
	}
	printPendingReplacement(context, agentId, reason, remoteRevocation);
}

async function savedAgentIsActive(
	context: LoginContext,
	agentId: string,
	status: string,
	binding: SavedLogin,
): Promise<boolean> {
	if (context.preserveAssignment && status !== "active")
		throw new CliError(
			"The assigned runtime is no longer active. Its credentials are preserved for inspection or cleanup.",
			"provisioning_not_active",
		);
	if (status === "pending") {
		if (context.target.kind === "named-agent") throw namedAuthorizationRequired(context);
		await replacePendingLogin(context, agentId, pendingReplacementReason(binding));
		return false;
	}
	if (!TERMINAL_AGENT_STATUSES.has(status)) return true;
	if (context.target.kind === "agent-session") await context.storage.deleteAgentConnection(agentId);
	return false;
}

async function savedProfile(context: LoginContext, api: YelloApi): Promise<AgentSelf | null> {
	try {
		return await waitForProfile(api, false);
	} catch (error) {
		if (context.flags.profile && isUnauthorizedProfileLookup(error)) return null;
		throw error;
	}
}

function reconcileSavedIdentity(context: LoginContext, binding: SavedLogin, agent: AgentSelf): void {
	assertSavedAgentIdentity(context.target, binding, agent);
	if (context.target.kind !== "named-agent" || context.target.selected.handle === agent.handle) return;
	context.storage.refreshIdentity(context.target, context.serverUrl, binding, {
		handle: agent.handle,
		name: agent.name,
		kind: agent.kind,
		profileId: agent.id,
	});
	throw new CliError(
		`This agent is now ${agent.handle}. Run yello --as ${agent.handle} login to authorize it.`,
		"identity_renamed",
	);
}

async function reuseActiveAgent(
	context: LoginContext,
	binding: SavedLogin,
	auth: ReturnType<typeof createAgentAuthClient>,
	grantedCapabilities: string[],
): Promise<AgentLoginResult | null> {
	const api = new YelloApi(context.serverUrl, auth, binding.agentId);
	const profileTarget = context.flags.profile ? await savedProfile(context, api) : undefined;
	if (profileTarget === null) return null;
	if (profileTarget) reconcileSavedIdentity(context, binding, profileTarget);
	if (profileTarget && profileTarget.username !== context.flags.profile) return null;
	// Explicit persistent login requests fresh device authorization, including new capabilities.
	if (context.flags.profile) return null;
	assertRequestedCapabilities(
		context.target.kind === "named-agent" && !context.flags.capability?.length ? [] : context.capabilities,
		grantedCapabilities,
		binding.agentId,
		"The saved agent does not have every requested capability. Log out the selected agent, then authorize the required capabilities.",
	);
	const agent = profileTarget ?? (await waitForProfile(api, false));
	reconcileSavedIdentity(context, binding, agent);
	context.storage.refreshIdentity(context.target, context.serverUrl, binding, {
		handle: agent.handle,
		name: agent.name,
		kind: agent.kind,
		profileId: agent.id,
	});
	return printAuthorized(context, agent, grantedCapabilities, true);
}

async function inspectSavedAgent(context: LoginContext, binding: SavedLogin): Promise<AgentLoginResult | null> {
	const agentId = binding.agentId;
	const auth = createAgentAuthClient(context.storage, {}, context.serverUrl);
	try {
		const status = await waitForReadiness(() => auth.agentStatus(agentId), isAgentAuthenticationRace);
		if (!(await savedAgentIsActive(context, agentId, status.status, binding))) return null;
		return await reuseActiveAgent(context, binding, auth, activeCapabilities(status.agent_capability_grants));
	} catch (error) {
		if (context.preserveAssignment || !isInvalidSavedAgent(error)) throw error;
		if (context.target.kind === "agent-session") await context.storage.deleteAgentConnection(agentId);
		return null;
	} finally {
		auth.destroy();
	}
}

async function reuseSavedLogin(context: LoginContext): Promise<AgentLoginResult | null> {
	const existing = context.storage.getBinding(context.target, context.serverUrl);
	if (!existing) return null;
	const connection = await context.storage.getAgentConnection(existing.agentId);
	const reused = connection ? await inspectSavedAgent(context, existing) : null;
	if (!reused && !context.flags.profile && context.target.kind === "agent-session")
		context.storage.deleteBinding(context.target, context.serverUrl, existing.agentId);
	return reused;
}

async function discardStagedRegistration(context: LoginContext): Promise<void> {
	const staged = context.storage.getRegistration(context.target.key, context.serverUrl);
	if (!staged) return;
	try {
		await revokeRemote(context.storage, staged.agentId);
	} finally {
		context.storage.abortRegistration(context.target.key, staged.agentId, context.serverUrl);
	}
}

function stagePendingApproval(context: LoginContext, pending: PendingRegistration, info: ApprovalInfo): void {
	const registeredAgentId = context.storage.lastSetAgentId;
	if (!registeredAgentId) return;
	pending.agentId = registeredAgentId;
	context.storage.stageRegistration(context.target.key, registeredAgentId, context.serverUrl, {
		approvalExpiresAt: approvalExpiration(info),
	});
}

function approvalRequiredData(context: LoginContext, info: ApprovalInfo, approvalUrl: string) {
	return {
		identity: "agent" as const,
		userCode: info.user_code ?? null,
		verificationUri: info.verification_uri ?? null,
		verificationUriComplete: info.verification_uri_complete ? approvalUrl : null,
		expiresIn: info.expires_in,
		interval: info.interval,
		...(context.flags.profile ? { profile: context.flags.profile } : {}),
	};
}

function printApprovalRequired(context: LoginContext, info: ApprovalInfo, approvalUrl: string): void {
	if (!context.emit) return;
	if (context.flags.pretty) {
		console.log(`Open ${cyan(approvalUrl)}`);
		if (info.user_code) console.log(`Approval code: ${bold(info.user_code)}`);
		console.log(dim("Waiting for browser approval…"));
	} else {
		printDocument(
			event(`${context.command}.approval_required`, approvalRequiredData(context, info, approvalUrl), {
				serverUrl: context.serverUrl,
			}),
		);
	}
	if (context.flags.open) openUrl(approvalUrl);
}

function approvalRequiredHandler(context: LoginContext, pending: PendingRegistration) {
	return async (info: ApprovalInfo) => {
		stagePendingApproval(context, pending, info);
		if (context.nonInteractive)
			throw new CliError("Yello registration needs manual approval.", "hook_approval_required");
		const approvalUrl = verificationUrl(info, context.serverUrl, context.flags.profile);
		printApprovalRequired(context, info, approvalUrl);
	};
}

function isTerminalRegistrationError(error: unknown): error is AgentAuthSDKError {
	return error instanceof AgentAuthSDKError && TERMINAL_REGISTRATION_CODES.has(error.code);
}

async function cleanUpFailedRegistration(
	context: LoginContext,
	pending: PendingRegistration,
	error: unknown,
): Promise<void> {
	const failedAgentId = error instanceof AgentAuthSDKError ? (error.agentId ?? pending.agentId) : pending.agentId;
	if (!failedAgentId || !isTerminalRegistrationError(error)) return;
	context.storage.abortRegistration(context.target.key, failedAgentId, context.serverUrl);
}

async function prepareFrictionlessLogin(
	context: LoginContext,
	host: Awaited<ReturnType<FileAgentStorage["ensureHostIdentity"]>>,
	runtimeName: string,
): Promise<(() => void) | null> {
	const frictionless =
		!context.flags.profile && hasExactDefaultCapabilities(context.capabilities)
			? await prepareAgentHost({
					serverUrl: context.serverUrl,
					host,
					name: runtimeName,
					capabilities: context.capabilities,
				})
			: null;
	if (context.requireFrictionless && !frictionless) {
		throw new CliError(
			"Creating this agent requires an active human login and the default capability set.",
			"frictionless_agent_required",
		);
	}
	return frictionless;
}

async function bootstrapFrictionlessAgent(
	context: LoginContext,
	auth: ReturnType<typeof createAgentAuthClient>,
	agentId: string,
	runtimeName: string,
	frictionless: boolean,
): Promise<void> {
	if (!frictionless) return;
	try {
		const username = context.flags.username ?? friendlyAgentUsername([runtimeName]);
		await bootstrapPrivateAgent(context.serverUrl, agentId, username);
	} catch (error) {
		await auth.disconnectAgent(agentId).catch(() => undefined);
		throw error;
	}
}

function assertConnectedProfile(context: LoginContext, agent: AgentSelf): void {
	if (context.flags.profile && (agent.username !== context.flags.profile || agent.kind !== "persistent")) {
		throw new CliError("The approved runtime was bound to a different persistent profile.", "profile_mismatch");
	}
	assertNamedIdentity(context, agent);
}

async function revokeDisplacedAgent(
	context: LoginContext,
	displaced: SavedLogin | null,
	connectedAgentId: string,
): Promise<void> {
	if (!displaced || displaced.agentId === connectedAgentId) return;
	try {
		await revokeRemote(context.storage, displaced.agentId);
	} finally {
		await context.storage.deleteAgentConnection(displaced.agentId);
	}
}

async function connectNewAgent(context: LoginContext): Promise<AgentLoginResult> {
	const pending: PendingRegistration = { agentId: null };
	let releaseBootstrap: (() => void) | null = null;
	const displaced = context.storage.getBinding(context.target, context.serverUrl);
	const identitiesBeforeRegistration = context.storage.listIdentities(context.serverUrl);
	const auth = createAgentAuthClient(
		context.storage,
		{ onApprovalRequired: approvalRequiredHandler(context, pending) },
		context.serverUrl,
	);
	try {
		const { provider } = await preflightLoginCapabilities(auth, context.serverUrl, context.capabilities);
		const host = await context.storage.ensureHostIdentity();
		const runtimeName = context.flags.name?.trim() || defaultRuntimeName();
		releaseBootstrap = await prepareFrictionlessLogin(context, host, runtimeName);
		const frictionless = releaseBootstrap !== null;
		const connected = await auth.connectAgent({
			provider,
			mode: "delegated",
			name: runtimeName,
			capabilities: context.capabilities,
			forceApproval: !frictionless,
			...(context.flags.profile ? { bindingMessage: persistentAgentBindingMessage(context.flags.profile) } : {}),
			...(context.flags.reason?.trim() ? { reason: context.flags.reason.trim() } : {}),
		});
		pending.agentId = connected.agentId;
		context.storage.stageRegistration(context.target.key, connected.agentId, context.serverUrl);
		const grantedCapabilities = activeCapabilities(connected.capabilityGrants);
		assertRequestedCapabilities(
			context.capabilities,
			grantedCapabilities,
			connected.agentId,
			"The approved agent does not have every requested capability.",
		);
		await bootstrapFrictionlessAgent(context, auth, connected.agentId, runtimeName, frictionless);
		releaseBootstrap?.();
		releaseBootstrap = null;
		const agent = await waitForProfile(new YelloApi(context.serverUrl, auth, connected.agentId), true);
		assertConnectedProfile(context, agent);
		context.storage.commitRegistration(context.target.key, connected.agentId, context.serverUrl, displaced, {
			expected: identitiesBeforeRegistration.find(({ handle }) => handle === agent.handle) ?? null,
			value: { handle: agent.handle, profileId: agent.id, name: agent.name, kind: agent.kind },
		});
		await revokeDisplacedAgent(context, displaced, connected.agentId);
		return printAuthorized(context, agent, grantedCapabilities, false);
	} catch (error) {
		await cleanUpFailedRegistration(context, pending, error);
		throw error;
	} finally {
		releaseBootstrap?.();
		auth.destroy();
	}
}

type AgentLoginOptions = {
	/** Hooks may create an unassigned session, never replace an existing attempt. */
	onlyIfUnassigned?: boolean;
	command?: string;
	emit?: boolean;
	enforceSelectedAgent?: boolean;
	requireFrictionless?: boolean;
	sessionOverride?: string;
};

function namedLoginFlags(
	flags: LoginFlags,
	target: AgentTarget,
	storage: FileAgentStorage,
	serverUrl: string,
): LoginContext["flags"] {
	if (target.kind !== "named-agent") return flags;
	const saved = storage.getBinding(target, serverUrl);
	// Unknown handles are resolved by the persistent-profile device approval flow.
	return saved?.kind === "ephemeral" ? flags : { ...flags, profile: target.selected.username };
}

function requireCompletedProvisioning(context: LoginContext) {
	const provisioning = context.storage.getProvisioning(context.target.key, context.serverUrl);
	if (provisioning && provisioning.phase !== "complete")
		throw new CliError(
			"This session belongs to an assigned provisioning attempt. Resume it with yello agent create --session using its assigned session.",
			"assigned_provisioning_session",
		);
	return provisioning;
}

function assertUnassignedSession({ storage, target, serverUrl }: LoginContext) {
	if (
		storage.getBinding(target, serverUrl) ||
		storage.getRegistration(target.key, serverUrl) ||
		storage.getProvisioning(target.key, serverUrl)
	)
		throw new CliError(
			"This session already has a Yello assignment or registration attempt.",
			"session_already_assigned",
		);
	if (!new FileHumanCredentialStorage().get(serverUrl))
		throw new CliError("Automatic registration requires a saved human login.", "missing_human_session");
}

export async function runAgentLogin(flags: LoginFlags, options: AgentLoginOptions = {}): Promise<AgentLoginResult> {
	let normalizedFlags: LoginContext["flags"] = flags;
	if (normalizedFlags.username) {
		normalizedFlags = { ...normalizedFlags, username: requestedAgentUsername(normalizedFlags.username) };
	}
	const serverUrl = getServerUrl();
	const storage = new FileAgentStorage();
	const target = resolveAgentTarget(
		options.sessionOverride ?? normalizedFlags.session,
		options.enforceSelectedAgent ?? true,
	);
	normalizedFlags = namedLoginFlags(normalizedFlags, target, storage, serverUrl);
	const context: LoginContext = {
		command: options.command ?? "login",
		emit: options.emit ?? true,
		target,
		flags: normalizedFlags,
		serverUrl,
		storage,
		capabilities: resolveCapabilities(flags.capability),
		requireFrictionless: options.requireFrictionless ?? false,
		nonInteractive: options.onlyIfUnassigned === true,
	};
	const releaseLoginLease = acquireLoginLease(target.key, serverUrl);
	try {
		if (options.onlyIfUnassigned) assertUnassignedSession(context);
		const provisioning = requireCompletedProvisioning(context);
		context.preserveAssignment = provisioning !== null;
		await discardStagedRegistration(context);
		const reused = await reuseSavedLogin(context);
		if (reused) return reused;
		if (provisioning)
			throw new CliError(
				"The assigned runtime cannot be reused. Inspect it with agent create --session; it will not be replaced automatically.",
				"assigned_provisioning_session",
			);
		if (target.kind === "named-agent" && !normalizedFlags.profile) throw namedAuthorizationRequired(context);
		return await connectNewAgent(context);
	} finally {
		releaseLoginLease();
	}
}

type HumanSession = NonNullable<Awaited<ReturnType<ReturnType<typeof createHumanAuthClient>["getSession"]>>["data"]>;

function printHumanAuthorized(
	flags: LoginFlags,
	serverUrl: string,
	session: HumanSession,
	alreadyAuthorized: boolean,
): void {
	const data = {
		identity: "human" as const,
		authorized: true,
		alreadyAuthorized,
		user: session.user,
		auth: { expiresAt: session.session.expiresAt },
	};
	if (flags.pretty) {
		const status = alreadyAuthorized ? "Already authorized" : "Authorized";
		console.log(`${green("✓")} ${status} as ${bold(session.user.name)} (${session.user.email})`);
		return;
	}
	printDocument(success("login", data, { serverUrl }));
}

async function inspectSavedHumanLogin(
	flags: LoginFlags,
	serverUrl: string,
	storage: FileHumanCredentialStorage,
): Promise<boolean> {
	if (!storage.get(serverUrl)) return false;
	const authClient = createHumanAuthClient(storage, serverUrl);
	let result: Awaited<ReturnType<typeof authClient.getSession>>;
	try {
		result = await authClient.getSession();
	} catch (error) {
		throw humanAuthError(error, "Unable to validate the saved human session.");
	}
	if (result.error) throw humanAuthError(result.error, "Unable to validate the saved human session.");
	if (!result.data) {
		storage.delete(serverUrl);
		return false;
	}
	printHumanAuthorized(flags, serverUrl, result.data, true);
	return true;
}

function printHumanApprovalRequired(
	flags: LoginFlags,
	serverUrl: string,
	approval: {
		user_code: string;
		verification_uri: string;
		verification_uri_complete: string;
		expires_in: number;
		interval: number;
	},
): void {
	const data = {
		identity: "human" as const,
		userCode: approval.user_code,
		verificationUri: approval.verification_uri,
		verificationUriComplete: approval.verification_uri_complete,
		expiresIn: approval.expires_in,
		interval: approval.interval,
	};
	if (flags.pretty) {
		console.log(`Open ${cyan(approval.verification_uri_complete || approval.verification_uri)}`);
		console.log(`Authorization code: ${bold(approval.user_code)}`);
		console.log(dim("Waiting for browser authorization…"));
	} else {
		printDocument(event("login.approval_required", data, { serverUrl }));
	}
	if (!flags.headless) openUrl(approval.verification_uri_complete || approval.verification_uri);
}

async function runHumanLogin(flags: LoginFlags): Promise<void> {
	const serverUrl = getServerUrl();
	const storage = new FileHumanCredentialStorage();
	if (await inspectSavedHumanLogin(flags, serverUrl, storage)) return;
	const authClient = createHumanAuthClient(storage, serverUrl);
	let approvalResult: Awaited<ReturnType<typeof authClient.device.code>>;
	try {
		approvalResult = await authClient.device.code({ client_id: HUMAN_DEVICE_CLIENT_ID });
	} catch (error) {
		throw humanAuthError(error, "Unable to start human device authorization.");
	}
	if (approvalResult.error || !approvalResult.data) {
		throw humanAuthError(approvalResult.error, "Unable to start human device authorization.");
	}
	const approval = approvalResult.data;
	printHumanApprovalRequired(flags, serverUrl, approval);
	const token = await pollForHumanToken(
		authClient.device.token,
		approval.device_code,
		approval.interval,
		Date.now() + approval.expires_in * 1000,
	);
	storage.set(serverUrl, {
		accessToken: token.access_token,
		tokenType: "Bearer",
		expiresAt: new Date(Date.now() + token.expires_in * 1000).toISOString(),
	});
	let sessionResult: Awaited<ReturnType<typeof authClient.getSession>>;
	try {
		sessionResult = await authClient.getSession();
	} catch (error) {
		throw humanAuthError(error, "Human authorization succeeded, but the session could not be loaded.");
	}
	if (sessionResult.error) {
		throw humanAuthError(sessionResult.error, "Human authorization succeeded, but the session could not be loaded.");
	}
	if (!sessionResult.data) {
		storage.delete(serverUrl);
		throw new CliError("The authorized human session is unavailable.", "missing_human_session");
	}
	storage.set(serverUrl, {
		accessToken: storage.get(serverUrl)?.accessToken ?? token.access_token,
		tokenType: "Bearer",
		expiresAt: new Date(sessionResult.data.session.expiresAt).toISOString(),
	});
	printHumanAuthorized(flags, serverUrl, sessionResult.data, false);
}

function assertLoginFlags(flags: LoginFlags): void {
	if (flags.agent) {
		if (flags.headless) {
			throw new CliError(
				"--headless is for human login only (without --agent or --as). Agent login does not open a browser unless --open is passed; omit --headless.",
				"invalid_arguments",
			);
		}
		return;
	}
	const agentFlags = [
		flags.name ? "--name" : null,
		flags.capability?.length ? "--capability" : null,
		flags.reason ? "--reason" : null,
		flags.session ? "--session" : null,
		flags.open ? "--open" : null,
	].filter((flag): flag is string => flag !== null);
	if (agentFlags.length > 0) {
		throw new CliError(`${agentFlags.join(", ")} require --agent.`, "invalid_arguments");
	}
}

async function runLogin(flags: LoginFlags): Promise<void> {
	const agent = resolveCommandIdentity(flags.agent) === "agent";
	const normalized = { ...flags, agent };
	assertLoginFlags(normalized);
	if (agent) {
		await runAgentLogin(normalized);
		return;
	}
	return runHumanLogin(normalized);
}

const loginCommand = define({
	name: "login",
	description: "Authorize a human or agent session through the browser",
	examples: `$ yello login
$ yello login --headless
$ yello login --agent --name "Research agent" --open
$ yello --as alice/research-agent login --open
$ yello login --agent --session worker-1`,
	args: {
		agent: { type: "boolean", description: "Authorize a new agent profile", default: false },
		name: { type: "string", description: "Runtime name shown during approval" },
		capability: {
			type: "string",
			multiple: true,
			description: "Additional capability (repeat to replace optional workflow defaults)",
		},
		reason: { type: "string", description: "Why this runtime needs access" },
		session: { type: "string", description: "Stable identity key for an unsupported agent harness" },
		headless: {
			type: "boolean",
			description: "Human login only (no --agent or --as): do not open the authorization page",
			default: false,
		},
		open: {
			type: "boolean",
			description: "Agent login only (--agent or --as): open the approval page; closed by default",
			default: false,
		},
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => runLogin(flags),
});

export default loginCommand;
