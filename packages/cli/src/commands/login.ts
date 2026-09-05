import { AgentAuthSDKError, type ApprovalInfo } from "@auth/agent";
import { persistentAgentBindingMessage, Username } from "@yellobook/server/username";
import { define } from "gunshi";
import { revokeRemote } from "@/lib/agent-revocation";
import { acquireLoginLease, FileAgentStorage, resolveSessionKey } from "@/lib/agent-storage";
import { friendlyAgentUsername, requestedAgentUsername } from "@/lib/agent-username";
import { type AgentSelf, YelloApi } from "@/lib/api";
import { bold, cyan, dim, green } from "@/lib/format";
import { bootstrapPrivateAgent, prepareAgentHost } from "@/lib/human-agent-bootstrap";
import { createHumanAuthClient, HUMAN_DEVICE_CLIENT_ID, humanAuthError, pollForHumanToken } from "@/lib/human-auth";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { CliError, event, prettyArg, printDocument, success } from "@/lib/json-output";
import { preflightLoginCapabilities } from "@/lib/login-capabilities";
import {
	createAgentAuthClient,
	defaultRuntimeName,
	getServerUrl,
	openUrl,
	selectedAgentHandle,
	WORKFLOW_CAPABILITIES,
} from "@/lib/runtime";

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
	profile?: string;
	capability?: string[];
	reason?: string;
	session?: string;
	headless: boolean;
	open: boolean;
	pretty: boolean;
};

type LoginContext = {
	command: string;
	emit: boolean;
	enforceSelectedAgent: boolean;
	flags: LoginFlags;
	serverUrl: string;
	storage: FileAgentStorage;
	sessionKey: string;
	sessionSource: string;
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

type SavedLogin = {
	agentId: string;
	approvalExpiresAt?: string;
};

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
const AGENT_READINESS_TIMEOUT_MS = 20_000;

async function waitForReadiness<T>(
	operation: () => Promise<T>,
	shouldRetry: (error: unknown) => boolean,
	timeoutMs = AGENT_READINESS_TIMEOUT_MS,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	let attempt = 0;
	for (;;) {
		try {
			return await operation();
		} catch (error) {
			const remaining = deadline - Date.now();
			if (!shouldRetry(error) || remaining <= 0) throw error;
			await Bun.sleep(Math.min(remaining, 1000, 100 + attempt * 100));
			attempt += 1;
		}
	}
}

function isAgentAuthenticationRace(error: unknown): boolean {
	return (
		(error instanceof AgentAuthSDKError && (error.status === 401 || error.code === "not_authenticated")) ||
		(error instanceof CliError &&
			error.status === 401 &&
			(error.code === "not_authenticated" || error.code === "http_401"))
	);
}

async function waitForProfile(api: YelloApi, includeUnboundProfile: boolean): Promise<AgentSelf> {
	return waitForReadiness(
		() => api.self(),
		(error) =>
			isAgentAuthenticationRace(error) ||
			(includeUnboundProfile &&
				error instanceof CliError &&
				(error.status === 401 || error.status === 403 || error.status === 404)),
	);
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

function matchesSelectedAgent(agent: AgentSelf): boolean {
	const selected = selectedAgentHandle();
	return !selected || agent.handle === selected.handle;
}

function matchesLoginTarget(agent: AgentSelf, profile?: string): boolean {
	return (!profile || agent.username === profile) && matchesSelectedAgent(agent);
}

function assertSelectedAgent(agent: AgentSelf): void {
	const selected = selectedAgentHandle();
	if (!selected || agent.handle === selected.handle) return;
	throw new CliError(`The approved runtime was bound to ${agent.handle}, not ${selected.handle}.`, "profile_mismatch");
}

function printAuthorized(
	context: LoginContext,
	agent: AgentSelf,
	grantedCapabilities: string[],
	alreadyAuthorized: boolean,
): AgentLoginResult {
	const { flags, serverUrl, sessionSource } = context;
	const data: AgentLoginResult = {
		identity: "agent" as const,
		authorized: true,
		alreadyAuthorized,
		handle: agent.handle,
		session: {
			source: sessionSource,
			...(flags.session ? { requiredEnvironment: { YELLO_AGENT_SESSION: flags.session } } : {}),
		},
		agent,
		capabilities: grantedCapabilities,
	};
	if (!context.emit) return data;
	if (flags.pretty) {
		const status = alreadyAuthorized ? "Already authorized" : "Authorized";
		console.log(`${green("✓")} ${status} as ${bold(agent.name)} (${agent.username})`);
		if (flags.session) console.log(`For later commands: export YELLO_AGENT_SESSION=${flags.session}`);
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
			context.storage.deleteSession(context.sessionKey, context.serverUrl);
		}
	}
	printPendingReplacement(context, agentId, reason, remoteRevocation);
}

async function inspectSavedAgent(context: LoginContext, binding: SavedLogin): Promise<AgentLoginResult | null> {
	const agentId = binding.agentId;
	const auth = createAgentAuthClient(context.storage, {}, context.serverUrl);
	try {
		const status = await waitForReadiness(() => auth.agentStatus(agentId), isAgentAuthenticationRace);
		if (status.status === "pending") {
			await replacePendingLogin(context, agentId, pendingReplacementReason(binding));
			return null;
		}
		if (TERMINAL_AGENT_STATUSES.has(status.status)) {
			await context.storage.deleteAgentConnection(agentId);
			return null;
		}
		const api = new YelloApi(context.serverUrl, auth, agentId);
		let profileTarget: AgentSelf | null = null;
		if (context.flags.profile) {
			try {
				profileTarget = await waitForProfile(api, false);
			} catch (error) {
				if (isUnauthorizedProfileLookup(error)) return null;
				throw error;
			}
		}
		const grantedCapabilities = activeCapabilities(status.agent_capability_grants);
		assertRequestedCapabilities(
			context.capabilities,
			grantedCapabilities,
			agentId,
			"The saved agent does not have every requested capability. Run `yello logout --agent`, then log in again to request a different grant set.",
		);
		const agent = profileTarget ?? (await waitForProfile(api, false));
		if (!matchesLoginTarget(agent, context.flags.profile)) return null;
		context.storage.setSession(context.sessionKey, agentId, context.serverUrl);
		context.storage.setIdentity(agent.handle, agentId, context.serverUrl, { name: agent.name, kind: agent.kind });
		return printAuthorized(context, agent, grantedCapabilities, true);
	} catch (error) {
		if (!isInvalidSavedAgent(error)) throw error;
		await context.storage.deleteAgentConnection(agentId);
		return null;
	} finally {
		auth.destroy();
	}
}

async function reuseSavedLogin(context: LoginContext): Promise<AgentLoginResult | null> {
	const existing = context.storage.getSession(context.sessionKey, context.serverUrl);
	if (!existing) return null;
	const connection = await context.storage.getAgentConnection(existing.agentId);
	const reused = connection ? await inspectSavedAgent(context, existing) : null;
	if (!reused && !context.flags.profile) context.storage.deleteSession(context.sessionKey, context.serverUrl);
	return reused;
}

async function discardStagedRegistration(context: LoginContext): Promise<void> {
	const staged = context.storage.getRegistration(context.sessionKey, context.serverUrl);
	if (!staged) return;
	try {
		await revokeRemote(context.storage, staged.agentId);
	} finally {
		context.storage.abortRegistration(context.sessionKey, staged.agentId, context.serverUrl);
	}
}

function stagePendingApproval(context: LoginContext, pending: PendingRegistration, info: ApprovalInfo): void {
	const registeredAgentId = context.storage.lastSetAgentId;
	if (!registeredAgentId) return;
	pending.agentId = registeredAgentId;
	context.storage.stageRegistration(context.sessionKey, registeredAgentId, context.serverUrl, {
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
	context.storage.abortRegistration(context.sessionKey, failedAgentId, context.serverUrl);
}

async function prepareFrictionlessLogin(
	context: LoginContext,
	host: Awaited<ReturnType<FileAgentStorage["ensureHostIdentity"]>>,
	runtimeName: string,
): Promise<boolean> {
	const frictionless =
		!context.flags.profile && hasExactDefaultCapabilities(context.capabilities)
			? await prepareAgentHost({
					serverUrl: context.serverUrl,
					host,
					name: runtimeName,
					capabilities: context.capabilities,
				})
			: false;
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
	if (context.flags.profile && agent.username !== context.flags.profile) {
		throw new CliError("The approved runtime was bound to a different persistent profile.", "profile_mismatch");
	}
	if (context.enforceSelectedAgent) assertSelectedAgent(agent);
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
	const displaced = context.storage.getSession(context.sessionKey, context.serverUrl);
	const auth = createAgentAuthClient(
		context.storage,
		{ onApprovalRequired: approvalRequiredHandler(context, pending) },
		context.serverUrl,
	);
	try {
		const { provider } = await preflightLoginCapabilities(auth, context.serverUrl, context.capabilities);
		const host = await context.storage.ensureHostIdentity();
		const runtimeName = context.flags.name?.trim() || defaultRuntimeName();
		const frictionless = await prepareFrictionlessLogin(context, host, runtimeName);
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
		context.storage.stageRegistration(context.sessionKey, connected.agentId, context.serverUrl);
		const grantedCapabilities = activeCapabilities(connected.capabilityGrants);
		assertRequestedCapabilities(
			context.capabilities,
			grantedCapabilities,
			connected.agentId,
			"The approved agent does not have every requested capability.",
		);
		await bootstrapFrictionlessAgent(context, auth, connected.agentId, runtimeName, frictionless);
		const agent = await waitForProfile(new YelloApi(context.serverUrl, auth, connected.agentId), true);
		assertConnectedProfile(context, agent);
		context.storage.commitRegistration(context.sessionKey, connected.agentId, context.serverUrl);
		context.storage.setIdentity(agent.handle, connected.agentId, context.serverUrl, {
			name: agent.name,
			kind: agent.kind,
		});
		await revokeDisplacedAgent(context, displaced, connected.agentId);
		return printAuthorized(context, agent, grantedCapabilities, false);
	} catch (error) {
		await cleanUpFailedRegistration(context, pending, error);
		throw error;
	} finally {
		auth.destroy();
	}
}

type AgentLoginOptions = {
	command?: string;
	emit?: boolean;
	enforceSelectedAgent?: boolean;
	requireFrictionless?: boolean;
	sessionOverride?: string;
};

export async function runAgentLogin(flags: LoginFlags, options: AgentLoginOptions = {}): Promise<AgentLoginResult> {
	let normalizedFlags = flags;
	if (flags.profile) {
		const profile = Username.safeParse(flags.profile);
		if (!profile.success) {
			throw new CliError(
				"Profile must be 3-32 characters using letters, numbers, or hyphens, without a leading or trailing hyphen.",
				"invalid_arguments",
			);
		}
		normalizedFlags = { ...flags, profile: profile.data };
	}
	if (normalizedFlags.username) {
		normalizedFlags = { ...normalizedFlags, username: requestedAgentUsername(normalizedFlags.username) };
	}
	const serverUrl = getServerUrl();
	const storage = new FileAgentStorage();
	const { key: sessionKey, source: sessionSource } = resolveSessionKey(
		options.sessionOverride ?? normalizedFlags.session,
	);
	const context: LoginContext = {
		command: options.command ?? "login",
		emit: options.emit ?? true,
		enforceSelectedAgent: options.enforceSelectedAgent ?? true,
		flags: normalizedFlags,
		serverUrl,
		storage,
		sessionKey,
		sessionSource,
		capabilities: resolveCapabilities(flags.capability),
		requireFrictionless: options.requireFrictionless ?? false,
	};
	const releaseLoginLease = acquireLoginLease(sessionKey, serverUrl);
	try {
		await discardStagedRegistration(context);
		const reused = await reuseSavedLogin(context);
		if (reused) return reused;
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
				"--headless is only available for human login; omit it or remove --agent.",
				"invalid_arguments",
			);
		}
		return;
	}
	const agentFlags = [
		flags.name ? "--name" : null,
		flags.profile ? "--profile" : null,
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
	const selected = selectedAgentHandle();
	const normalized = selected ? { ...flags, agent: true, profile: selected.username } : flags;
	assertLoginFlags(normalized);
	if (normalized.agent) {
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
$ yello login --agent --profile research-agent --open
$ yello login --agent --session worker-1`,
	args: {
		agent: { type: "boolean", description: "Authorize a new agent profile", default: false },
		name: { type: "string", description: "Runtime name shown during approval" },
		profile: { type: "string", description: "Persistent agent username to bind this runtime to" },
		capability: {
			type: "string",
			multiple: true,
			description: "Additional capability (repeat to replace optional workflow defaults)",
		},
		reason: { type: "string", description: "Why this runtime needs access" },
		session: { type: "string", description: "Stable identity key for an unsupported agent harness" },
		headless: { type: "boolean", description: "Do not open the human authorization page", default: false },
		open: { type: "boolean", description: "Open the approval page in the default browser", default: false },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => runLogin(flags),
});

export default loginCommand;
