import { AgentAuthSDKError, type ApprovalInfo } from "@auth/agent";
import { persistentAgentBindingMessage } from "@yellobook/server/username";
import { AttemptStorage, acquireLoginLease, type FileAgentStorage, type IdentityDetails } from "@/lib/agent-storage";
import { type AgentSelf, YelloApi } from "@/lib/api";
import { bold, cyan, dim, green } from "@/lib/format";
import { bootstrapPrivateAgent, prepareAgentHost } from "@/lib/human-agent-bootstrap";
import { CliError, event, printDocument, success } from "@/lib/json-output";
import { preflightLoginCapabilities } from "@/lib/login-capabilities";
import {
	type AgentHandle,
	createAgentAuthClient,
	defaultRuntimeName,
	openUrl,
	WORKFLOW_CAPABILITIES,
} from "@/lib/runtime";

const defaultCapabilities = new Set<string>(WORKFLOW_CAPABILITIES);

export function resolveCapabilities(values: string[] | undefined): string[] {
	if (!values?.length) return [...WORKFLOW_CAPABILITIES];
	const capabilities = values.flatMap((value) => value.split(/[\s,]+/)).filter(Boolean);
	return [...new Set(["profile:read", ...capabilities])];
}

export function hasOnlyWorkflowCapabilities(capabilities: readonly string[]): boolean {
	return (
		capabilities.includes("profile:read") && capabilities.every((capability) => defaultCapabilities.has(capability))
	);
}

/**
 * What the authorization should produce.
 *
 * - `create`: a new ephemeral agent. The server assigns the username, so the
 *   handle is unknown until the profile resolves.
 * - `bind`: this runtime bound to an existing persistent agent named by handle.
 */
export type AuthorizationTarget = { mode: "create"; name: string } | { mode: "bind"; handle: AgentHandle };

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

const INVALID_SAVED_AGENT_CODES = new Set([
	"agent_not_found",
	"agent_rejected",
	"agent_revoked",
	"agent_expired",
	"agent_claimed",
]);
const AGENT_READINESS_TIMEOUT_MS = 20_000;

export function identityDetails(agent: AgentSelf): IdentityDetails {
	return {
		profileId: agent.id,
		name: agent.name,
		kind: agent.kind,
		swarms: agent.swarms.map((swarm) => ({ id: swarm.id, name: swarm.name })),
	};
}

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

/** A runtime the server no longer honors for its profile resolves to null so the caller rebinds. */
async function resolveSavedProfile(api: YelloApi): Promise<AgentSelf | null> {
	try {
		return await waitForProfile(api, false);
	} catch (error) {
		if (error instanceof CliError && (error.status === 401 || error.status === 403)) return null;
		throw error;
	}
}

/**
 * Reuse credentials already bound to a handle. Returns false when the caller
 * should authorize afresh; runtimes the server no longer honors are forgotten.
 */
export async function reuseBoundIdentity(options: AuthorizationOptions, handle: AgentHandle): Promise<boolean> {
	const identity = options.storage.getIdentity(handle.handle, options.serverUrl);
	if (!identity) return false;
	if (!(await options.storage.getAgentConnection(identity.agentId))) {
		options.storage.deleteIdentity(handle.handle, options.serverUrl);
		return false;
	}
	const auth = createAgentAuthClient(options.storage, {}, options.serverUrl);
	try {
		const status = await waitForReadiness(() => auth.agentStatus(identity.agentId), isAgentAuthenticationRace);
		if (status.status !== "active") {
			await options.storage.deleteAgentConnection(identity.agentId);
			return false;
		}
		const capabilities = activeCapabilities(status.agent_capability_grants);
		assertRequestedCapabilities(
			options.capabilities,
			capabilities,
			identity.agentId,
			`The saved agent does not have every requested capability. Run \`yello --as ${handle.handle} logout\`, then authorize again to request a different grant set.`,
		);
		const agent = await resolveSavedProfile(new YelloApi(options.serverUrl, auth, identity.agentId));
		if (agent?.handle !== handle.handle) return false;
		options.storage.setIdentity(handle.handle, options.serverUrl, identity.agentId, identityDetails(agent));
		printAuthorized(options, { agentId: identity.agentId, agent, capabilities, alreadyAuthorized: true });
		return true;
	} catch (error) {
		if (!(error instanceof AgentAuthSDKError && INVALID_SAVED_AGENT_CODES.has(error.code))) throw error;
		await options.storage.deleteAgentConnection(identity.agentId);
		return false;
	} finally {
		auth.destroy();
	}
}

function verificationUrl(info: ApprovalInfo, serverUrl: string, profile?: string): string {
	const value = info.verification_uri_complete ?? info.verification_uri ?? serverUrl;
	if (!profile) return value;
	const url = new URL(value, serverUrl);
	url.searchParams.set("profile", profile);
	return url.toString();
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
			? { handle: target.handle.handle, profile: target.handle.handle }
			: { name: target.name }),
	};
}

function approvalRequiredHandler(options: AuthorizationOptions, target: AuthorizationTarget) {
	return async (info: ApprovalInfo) => {
		const profile = target.mode === "bind" ? target.handle.handle : undefined;
		const approvalUrl = verificationUrl(info, options.serverUrl, profile);
		if (options.pretty) {
			console.log(`Open ${cyan(approvalUrl)}`);
			if (info.user_code) console.log(`Approval code: ${bold(info.user_code)}`);
			console.log(dim("Waiting for browser approval…"));
		} else {
			const data = approvalEventData(info, target, approvalUrl);
			printDocument(event(`${options.command}.approval_required`, data, { serverUrl: options.serverUrl }));
		}
		if (options.open) openUrl(approvalUrl);
	};
}

type RegisteredRuntime = { agentId: string; capabilities: string[]; frictionless: boolean };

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
		target.mode === "create" && hasOnlyWorkflowCapabilities(options.capabilities)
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
		...(target.mode === "bind" ? { bindingMessage: persistentAgentBindingMessage(target.handle.handle) } : {}),
		...(options.reason?.trim() ? { reason: options.reason.trim() } : {}),
	});
	const capabilities = activeCapabilities(connected.capabilityGrants);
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
		await bootstrapPrivateAgent(options.serverUrl, runtime.agentId, { name: target.name });
	}
	const agent = await waitForProfile(new YelloApi(options.serverUrl, auth, runtime.agentId), true);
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
 * frictionless under a human session with an allowed subset of workflow
 * capabilities; everything else goes through browser approval. The attempt
 * runs against an in-memory copy of the connection store: the connection and
 * its identity reach the file together, only once the profile resolves, so a
 * timeout, mismatch, or killed process leaves no key behind and cannot disturb
 * other identities.
 */
export async function authorizeAgent(
	options: AuthorizationOptions,
	target: AuthorizationTarget,
): Promise<AuthorizedAgent> {
	// All frictionless creations consume the same host defaults, so serialize
	// them until registration and bootstrap have both completed.
	const releaseCreationLease =
		target.mode === "create" ? acquireLoginLease("frictionless-agent-creation", options.serverUrl) : undefined;
	try {
		const attempt = new AttemptStorage(options.storage.file);
		const auth = createAgentAuthClient(
			attempt,
			{ onApprovalRequired: approvalRequiredHandler(options, target) },
			options.serverUrl,
		);
		let runtime: RegisteredRuntime | undefined;
		let committed = false;
		try {
			runtime = await registerRuntime(auth, options, target);
			assertRequestedCapabilities(
				options.capabilities,
				runtime.capabilities,
				runtime.agentId,
				"The approved agent does not have every requested capability.",
			);
			const agent = await resolveRegisteredProfile(auth, options, target, runtime);
			const connection = await attempt.getAgentConnection(runtime.agentId);
			if (!connection) throw new Error(`Runtime ${runtime.agentId} was registered without a local connection.`);
			options.storage.setAuthorizedIdentity(agent.handle, options.serverUrl, connection, identityDetails(agent));
			committed = true;
			return { agentId: runtime.agentId, agent, capabilities: runtime.capabilities, alreadyAuthorized: false };
		} catch (error) {
			if (runtime && !committed) await auth.disconnectAgent(runtime.agentId).catch(() => undefined);
			throw error;
		} finally {
			auth.destroy();
		}
	} finally {
		releaseCreationLease?.();
	}
}
