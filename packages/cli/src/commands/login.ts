import { AgentAuthSDKError, type ApprovalInfo } from "@auth/agent";
import { define } from "gunshi";
import { revokeRemote } from "../lib/agent-revocation.js";
import { acquireLoginLease, FileAgentStorage, resolveSessionKey } from "../lib/agent-storage.js";
import { type AgentSelf, YelloApi } from "../lib/api.js";
import { bold, cyan, dim, green } from "../lib/format.js";
import { CliError, event, prettyArg, printDocument, success } from "../lib/json-output.js";
import { preflightLoginCapabilities } from "../lib/login-capabilities.js";
import {
	createAgentAuthClient,
	defaultRuntimeName,
	getServerUrl,
	openUrl,
	WORKFLOW_CAPABILITIES,
} from "../lib/runtime.js";

export function resolveCapabilities(values: string[] | undefined): string[] {
	if (!values?.length) return [...WORKFLOW_CAPABILITIES];
	const capabilities = values.flatMap((value) => value.split(/[\s,]+/)).filter(Boolean);
	return [...new Set(["profile:read", ...capabilities])];
}

function verificationUrl(info: ApprovalInfo, serverUrl: string): string {
	return info.verification_uri_complete ?? info.verification_uri ?? serverUrl;
}

type LoginFlags = {
	name?: string;
	capability?: string[];
	reason?: string;
	session?: string;
	open: boolean;
	restart: boolean;
	pretty: boolean;
};

type LoginContext = {
	flags: LoginFlags;
	serverUrl: string;
	storage: FileAgentStorage;
	sessionKey: string;
	sessionSource: string;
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

type PendingReplacementReason = "approval_expired" | "missing_expiry" | "restart_requested";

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

async function waitForProfile(api: YelloApi) {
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

function printAuthorized(
	context: LoginContext,
	agent: AgentSelf,
	grantedCapabilities: string[],
	alreadyAuthorized: boolean,
): void {
	const { flags, serverUrl, sessionSource } = context;
	const data = {
		authorized: true,
		alreadyAuthorized,
		session: {
			source: sessionSource,
			...(flags.session ? { requiredEnvironment: { YELLO_AGENT_SESSION: flags.session } } : {}),
		},
		agent,
		capabilities: grantedCapabilities,
	};
	if (flags.pretty) {
		const status = alreadyAuthorized ? "Already authorized" : "Authorized";
		console.log(`${green("✓")} ${status} as ${bold(agent.name)} (${agent.username})`);
		if (flags.session) console.log(`For later commands: export YELLO_AGENT_SESSION=${flags.session}`);
		return;
	}
	printDocument(success("login", data, { serverUrl, agentId: agent.id }));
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

function pendingReplacementReason(binding: SavedLogin, restart: boolean): PendingReplacementReason | null {
	if (restart) return "restart_requested";
	if (!binding.approvalExpiresAt) return "missing_expiry";
	const expiresAt = Date.parse(binding.approvalExpiresAt);
	if (!Number.isFinite(expiresAt)) return "missing_expiry";
	return expiresAt <= Date.now() ? "approval_expired" : null;
}

function printPendingReplacement(
	context: LoginContext,
	agentId: string,
	reason: PendingReplacementReason,
	remoteRevocation: Awaited<ReturnType<typeof revokeRemote>>,
): void {
	if (context.flags.pretty) {
		const description =
			reason === "restart_requested" ? "Pending approval restarted." : "Abandoned approval cleared.";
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

function pendingApprovalError(binding: SavedLogin, status: string): CliError {
	return new CliError(
		"This agent authorization is still pending. Complete browser approval, or run login again with --restart.",
		"approval_pending",
		undefined,
		{
			agentId: binding.agentId,
			status,
			approvalExpiresAt: binding.approvalExpiresAt,
			restartAvailable: true,
		},
	);
}

async function inspectSavedAgent(context: LoginContext, binding: SavedLogin): Promise<boolean> {
	const agentId = binding.agentId;
	const auth = createAgentAuthClient(context.storage, {}, context.serverUrl);
	try {
		const status = await auth.agentStatus(agentId);
		if (status.status === "pending") {
			const reason = pendingReplacementReason(binding, context.flags.restart);
			if (!reason) throw pendingApprovalError(binding, status.status);
			await replacePendingLogin(context, agentId, reason);
			return false;
		}
		if (TERMINAL_AGENT_STATUSES.has(status.status)) {
			await context.storage.deleteAgentConnection(agentId);
			return false;
		}
		const grantedCapabilities = activeCapabilities(status.agent_capability_grants);
		assertRequestedCapabilities(
			context.capabilities,
			grantedCapabilities,
			agentId,
			"The saved agent does not have every requested capability. Run `yello logout`, then log in again to request a different grant set.",
		);
		const agent = await new YelloApi(context.serverUrl, auth, agentId).self();
		context.storage.setSession(context.sessionKey, agentId, context.serverUrl);
		printAuthorized(context, agent, grantedCapabilities, true);
		return true;
	} catch (error) {
		if (!isInvalidSavedAgent(error)) throw error;
		await context.storage.deleteAgentConnection(agentId);
		return false;
	} finally {
		auth.destroy();
	}
}

async function reuseSavedLogin(context: LoginContext): Promise<boolean> {
	const existing = context.storage.getSession(context.sessionKey, context.serverUrl);
	if (!existing) return false;
	const connection = await context.storage.getAgentConnection(existing.agentId);
	const reused = connection ? await inspectSavedAgent(context, existing) : false;
	if (!reused) context.storage.deleteSession(context.sessionKey, context.serverUrl);
	return reused;
}

function approvalRequiredHandler(context: LoginContext, pending: PendingRegistration) {
	return async (info: ApprovalInfo) => {
		const registeredAgentId = context.storage.lastSetAgentId;
		if (registeredAgentId) {
			pending.agentId = registeredAgentId;
			context.storage.setSession(context.sessionKey, registeredAgentId, context.serverUrl, {
				approvalExpiresAt: approvalExpiration(info),
			});
		}
		const data = {
			userCode: info.user_code ?? null,
			verificationUri: info.verification_uri ?? null,
			verificationUriComplete: info.verification_uri_complete ?? null,
			expiresIn: info.expires_in,
			interval: info.interval,
		};
		if (context.flags.pretty) {
			console.log(`Open ${cyan(verificationUrl(info, context.serverUrl))}`);
			if (info.user_code) console.log(`Approval code: ${bold(info.user_code)}`);
			console.log(dim("Waiting for browser approval…"));
		} else {
			printDocument(event("login.approval_required", data, { serverUrl: context.serverUrl }));
		}
		if (context.flags.open) openUrl(verificationUrl(info, context.serverUrl));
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
	context.storage.deleteSession(context.sessionKey, context.serverUrl);
	await context.storage.deleteAgentConnection(failedAgentId);
}

async function connectNewAgent(context: LoginContext): Promise<void> {
	const pending: PendingRegistration = { agentId: null };
	const auth = createAgentAuthClient(
		context.storage,
		{ onApprovalRequired: approvalRequiredHandler(context, pending) },
		context.serverUrl,
	);
	try {
		const { provider } = await preflightLoginCapabilities(auth, context.serverUrl, context.capabilities);
		await context.storage.ensureHostIdentity();
		const connected = await auth.connectAgent({
			provider,
			mode: "delegated",
			name: context.flags.name?.trim() || defaultRuntimeName(),
			capabilities: context.capabilities,
			...(context.flags.reason?.trim() ? { reason: context.flags.reason.trim() } : {}),
		});
		pending.agentId = connected.agentId;
		context.storage.setSession(context.sessionKey, connected.agentId, context.serverUrl);
		const grantedCapabilities = activeCapabilities(connected.capabilityGrants);
		assertRequestedCapabilities(
			context.capabilities,
			grantedCapabilities,
			connected.agentId,
			"The approved agent does not have every requested capability.",
		);
		const agent = await waitForProfile(new YelloApi(context.serverUrl, auth, connected.agentId));
		printAuthorized(context, agent, grantedCapabilities, false);
	} catch (error) {
		await cleanUpFailedRegistration(context, pending, error);
		throw error;
	} finally {
		auth.destroy();
	}
}

async function runLogin(flags: LoginFlags): Promise<void> {
	const serverUrl = getServerUrl();
	const storage = new FileAgentStorage();
	const { key: sessionKey, source: sessionSource } = resolveSessionKey(flags.session);
	const context: LoginContext = {
		flags,
		serverUrl,
		storage,
		sessionKey,
		sessionSource,
		capabilities: resolveCapabilities(flags.capability),
	};
	const releaseLoginLease = acquireLoginLease(sessionKey, serverUrl);
	try {
		if (await reuseSavedLogin(context)) return;
		await connectNewAgent(context);
	} finally {
		releaseLoginLease();
	}
}

const loginCommand = define({
	name: "login",
	description: "Authorize this agent session through the browser",
	examples: `$ yello login --name "Research agent" --open
$ yello login --session worker-1
$ yello login --restart`,
	args: {
		name: { type: "string", description: "Runtime name shown during approval" },
		capability: {
			type: "string",
			multiple: true,
			description: "Additional capability (repeat to replace optional workflow defaults)",
		},
		reason: { type: "string", description: "Why this runtime needs access" },
		session: { type: "string", description: "Stable identity key for an unsupported agent harness" },
		open: { type: "boolean", description: "Open the approval page in the default browser", default: false },
		restart: { type: "boolean", description: "Replace a saved pending approval", default: false },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => runLogin(flags),
});

export default loginCommand;
