import { AgentAuthSDKError } from "@auth/agent";
import type { AgentLoginResult } from "@/commands/login";
import { isAgentAuthenticationRace, waitForProfile, waitForReadiness } from "@/lib/agent-readiness";
import { revokeRemote } from "@/lib/agent-revocation";
import { acquireLoginLease, FileAgentStorage, type ProvisioningAttempt, resolveSessionKey } from "@/lib/agent-storage";
import { friendlyAgentUsername, requestedAgentUsername } from "@/lib/agent-username";
import { YelloApi } from "@/lib/api";
import { cliCommand } from "@/lib/current-cli";
import type { AgentSharing } from "@/lib/directory-sharing";
import {
	acquireBootstrapLease,
	assertOrganizationMember,
	bootstrapEphemeralAgent,
	prepareAgentHost,
} from "@/lib/human-agent-bootstrap";
import { CliError, errorDocument, event, isBrokenPipeError, printDocument, printSuccess } from "@/lib/json-output";
import { preflightLoginCapabilities } from "@/lib/login-capabilities";
import { standaloneActivation, standaloneEnvironment } from "@/lib/recovery-command";
import { assertRequestActive, requestDelay, requestScope } from "@/lib/request";
import { createAgentAuthClient, defaultRuntimeName, getServerUrl, WORKFLOW_CAPABILITIES } from "@/lib/runtime";

export type AssignedAgentResult = AgentLoginResult & {
	attemptId: string;
	session: { source: string; requiredEnvironment: ReturnType<typeof standaloneEnvironment> };
};

type Options = {
	/** Internal pinned origin used by native startup. */
	serverUrl?: string;
	nonInteractive?: boolean;
	name?: string;
	username?: string;
	/** Omitted sharing leaves visibility to the server default. */
	sharing?: AgentSharing;
	session?: string;
	command?: string;
	emit?: boolean;
	pretty?: boolean;
};

type Context = { storage: FileAgentStorage; serverUrl: string; key: string; session: string; options: Options };

type Auth = ReturnType<typeof createAgentAuthClient>;

function loadAttempt(c: Context): ProvisioningAttempt {
	const saved = c.storage.getProvisioning(c.key, c.serverUrl);

	if (!saved) throw new CliError("No provisioning attempt is saved for this session.", "unknown_provisioning_session");

	return saved;
}

function prepareAttempt(c: Context): ProvisioningAttempt {
	const name = c.options.name?.trim();
	const username = c.options.username === undefined ? undefined : requestedAgentUsername(c.options.username);

	if (name !== undefined && (!name || name.length > 100))
		throw new CliError("Display name must contain 1–100 characters.", "invalid_arguments");

	if (c.options.session !== undefined) {
		const saved = loadAttempt(c);

		if ((name !== undefined && name !== saved.name) || (username !== undefined && username !== saved.username))
			throw new CliError(
				"The supplied name or username differs from the saved provisioning attempt.",
				"provisioning_options_conflict",
			);

		return saved;
	}

	const runtimeName = name ?? defaultRuntimeName();
	const chosenUsername = username ?? friendlyAgentUsername([runtimeName]);

	const attempt: ProvisioningAttempt = {
		sharing: c.options.sharing,
		name: runtimeName,
		username: chosenUsername,
		phase: "ready",
		identities: c.storage
			.listIdentities(c.serverUrl)
			.filter(({ handle }) => handle.split("/").at(-1) === chosenUsername),
	};

	c.storage.setProvisioning(c.key, c.serverUrl, attempt);

	return attempt;
}

function printApproval(c: Context, attempt: ProvisioningAttempt): void {
	if (!attempt.approval || c.options.emit === false) return;
	const info = attempt.approval.info;
	const url = info.verification_uri_complete ?? info.verification_uri;

	if (c.options.pretty) console.log(`Open ${url}\nApproval code: ${info.user_code ?? ""}`);
	else
		printDocument(
			event(
				`${c.options.command ?? "agent.create"}.approval_required`,
				{
					verificationUri: info.verification_uri,
					verificationUriComplete: info.verification_uri_complete,
					userCode: info.user_code,
					session: c.session,
				},
				{ serverUrl: c.serverUrl },
			),
		);
}

async function register(c: Context, auth: Auth, attempt: ProvisioningAttempt): Promise<void> {
	if (attempt.sharing?.organizationId) await assertOrganizationMember(c.serverUrl, attempt.sharing.organizationId);
	const { provider } = await preflightLoginCapabilities(auth, c.serverUrl, WORKFLOW_CAPABILITIES);
	const host = await c.storage.ensureHostIdentity();

	const release = await prepareAgentHost({
		serverUrl: c.serverUrl,
		host,
		name: attempt.name,
		capabilities: WORKFLOW_CAPABILITIES,
	});

	if (!release)
		throw new CliError("Creating this agent requires an active human login.", "frictionless_agent_required");

	try {
		c.storage.setProvisioning(c.key, c.serverUrl, { ...attempt, phase: "registering" });
		c.storage.trackProvisioning(c.key, c.serverUrl);

		const connected = await auth.connectAgent({
			provider,
			mode: "delegated",
			name: attempt.name,
			capabilities: [...WORKFLOW_CAPABILITIES],
			forceApproval: false,
			signal: requestScope.getStore(),
		});

		assertCapabilities(connected.capabilityGrants);
		// Do not disconnect on bootstrap failure: the server may have committed it.
		await bootstrapEphemeralAgent(c.serverUrl, connected.agentId, attempt.username, attempt.sharing);
	} catch (error) {
		// Better Auth's rate limiter refuses a 429 before any endpoint runs, and the
		// SDK only surfaces a status from the register POST itself. Other failures, or
		// a runtime already saved by the SDK, may have committed, so they stay uncertain.
		const current = loadAttempt(c);

		if (!(error instanceof AgentAuthSDKError && error.status === 429) || current.agentId) throw error;
		c.storage.setProvisioning(c.key, c.serverUrl, { ...current, phase: "ready" });
		throw new CliError(
			"Agent registration is rate limited. Wait a minute, then retry the saved attempt.",
			"registration_rate_limited",
			429,
		);
	} finally {
		release();
	}
}

function assertCapabilities(grants: readonly { capability: string; status: string }[]): string[] {
	const active = grants.flatMap(({ status, capability }) => (status === "active" ? [capability] : []));
	const missing = WORKFLOW_CAPABILITIES.filter((capability) => !active.includes(capability));

	if (missing.length)
		throw new CliError("The assigned runtime is missing requested capabilities.", "capabilities_missing", undefined, {
			missingCapabilities: missing,
		});

	return active;
}

async function approvedStatus(c: Context, auth: Auth, attempt: ProvisioningAttempt, agentId: string) {
	let status = await waitForReadiness(() => auth.agentStatus(agentId), isAgentAuthenticationRace);

	if (status.status === "pending" && c.options.nonInteractive)
		throw new CliError(
			"The saved runtime needs approval. Resume its provisioning explicitly.",
			"provisioning_not_active",
		);

	if (status.status === "pending") printApproval(c, attempt);
	const expires = attempt.approval ? Date.parse(attempt.approval.expiresAt) : Date.now();

	while (status.status === "pending" && Date.now() < expires) {
		assertRequestActive();
		await requestDelay(Math.min(1000, Math.max(1, expires - Date.now())));
		status = await waitForReadiness(() => auth.agentStatus(agentId), isAgentAuthenticationRace);
	}

	// An ended session's runtime is expired; the profile request that follows reactivates it.
	if (status.status !== "active" && status.status !== "expired")
		throw new CliError(
			`The saved runtime is ${status.status}; it will not be replaced automatically.`,
			"provisioning_not_active",
		);

	return status;
}

async function resolveProfile(c: Context, api: YelloApi, attempt: ProvisioningAttempt, agentId: string) {
	try {
		return await waitForProfile(api, false);
	} catch (error) {
		// A response may have been lost after bootstrap committed. Inspect first;
		// only an unbound active runtime needs the idempotent bootstrap endpoint.
		if (!(error instanceof CliError) || ![401, 403, 404].includes(error.status ?? 0) || attempt.phase === "complete")
			throw error;
		const release = await acquireBootstrapLease(c.serverUrl);

		try {
			await bootstrapEphemeralAgent(c.serverUrl, agentId, attempt.username, attempt.sharing);
		} finally {
			release();
		}

		return waitForProfile(api, true);
	}
}

async function finish(c: Context, auth: Auth, attempt: ProvisioningAttempt): Promise<AssignedAgentResult> {
	if (attempt.phase === "cancelled")
		throw new CliError(
			"This provisioning attempt was cancelled. Create a new agent without --resume.",
			"provisioning_cancelled",
		);

	if (!attempt.agentId)
		throw new CliError(
			"Registration has an uncertain outcome. No replacement was created; inspect the account before starting another attempt.",
			"registration_outcome_unknown",
		);
	const agentId = attempt.agentId;
	const status = await approvedStatus(c, auth, attempt, agentId);
	const capabilities = assertCapabilities(status.agent_capability_grants);
	const agent = await resolveProfile(c, new YelloApi(c.serverUrl, auth, agentId), attempt, agentId);

	if (agent.agentAuthId !== agentId || (attempt.phase !== "complete" && agent.username !== attempt.username))
		throw new CliError("The saved runtime resolves to a different agent identity.", "identity_mismatch");

	if (attempt.phase !== "complete")
		c.storage.commitRegistration(c.key, agentId, c.serverUrl, null, {
			expected: attempt.identities.find(({ handle }) => handle === agent.handle) ?? null,
			value: { handle: agent.handle, name: agent.name, kind: agent.kind, profileId: agent.id },
		});
	else if (c.storage.getSession(c.key, c.serverUrl)?.agentId !== agentId)
		throw new CliError("The assigned session changed after provisioning.", "identity_conflict");

	return {
		identity: "agent",
		attemptId: c.session,
		authorized: true,
		alreadyAuthorized: attempt.phase === "complete",
		handle: agent.handle,
		session: { source: "flag", requiredEnvironment: standaloneEnvironment(c.session) },
		agent,
		capabilities,
	};
}

function provisioningError(c: Context, cause: unknown): CliError {
	if (cause instanceof CliError && cause.code === "provisioning_cancelled") {
		const fresh = cliCommand(["agent", "create"]);

		return new CliError(
			`This provisioning attempt was cancelled. Start a new attempt with: ${fresh}`,
			cause.code,
			cause.status,
			{ recoveryCommand: fresh },
		);
	}

	const attempt = c.storage.getProvisioning(c.key, c.serverUrl);
	const retry = cliCommand(["agent", "create", "--resume", c.session]);
	const cleanup = cliCommand(["agent", "create", "--resume", c.session, "--cancel"]);
	const failureDetails = errorDocument(cause).error;

	return new CliError(
		`${failureDetails.message}\nRetry: ${retry}\nCleanup: ${cleanup}`,
		failureDetails.code,
		failureDetails.status,
		{
			cause: failureDetails,
			attemptId: c.session,
			session: { requiredEnvironment: standaloneEnvironment(c.session) },
			agentId: attempt?.agentId,
			recoveryCommand: retry,
			cleanupCommand: cleanup,
		},
	);
}

export async function provisionAssignedAgent(options: Options): Promise<AssignedAgentResult> {
	const session = options.session?.trim() ?? `agent-${crypto.randomUUID()}`;

	if (!/^agent-[a-zA-Z0-9-]+$/.test(session))
		throw new CliError("Use the agent session returned by agent create.", "invalid_arguments");

	const c: Context = {
		options,
		session,
		key: resolveSessionKey(session).key,
		serverUrl: options.serverUrl ?? getServerUrl(),
		storage: new FileAgentStorage(),
	};

	const release = acquireLoginLease(c.key, c.serverUrl);
	let auth: Auth | undefined;

	try {
		const attempt = prepareAttempt(c);
		auth = createAgentAuthClient(
			c.storage,
			{
				onApprovalRequired(info) {
					const current = loadAttempt(c);

					const updated = {
						...current,
						approval: { info, expiresAt: new Date(Date.now() + info.expires_in * 1000).toISOString() },
					};

					c.storage.setProvisioning(c.key, c.serverUrl, updated);
					printApproval(c, updated);

					if (options.nonInteractive)
						throw new CliError(
							"The saved runtime needs approval. Resume its provisioning explicitly.",
							"provisioning_not_active",
						);
				},
			},
			c.serverUrl,
		);

		if (attempt.phase === "ready") await register(c, auth, attempt);
		const result = await finish(c, auth, loadAttempt(c));

		if (options.emit !== false) {
			if (options.pretty)
				console.log(`Authorized as ${result.handle}\nFor later commands: ${standaloneActivation(session)}`);
			else
				printSuccess(options.command ?? "agent.create", result, {
					serverUrl: c.serverUrl,
					agentId: result.agent.id,
				});
		}

		return result;
	} catch (error) {
		if (isBrokenPipeError(error) || !c.storage.getProvisioning(c.key, c.serverUrl)) throw error;
		throw provisioningError(c, error);
	} finally {
		auth?.destroy();
		release();
	}
}

/** Cancel only this attempt. Keep credentials when remote revocation fails so cleanup can be retried. */
export async function cancelProvisioning(storage: FileAgentStorage, serverUrl: string, key: string) {
	const attempt = storage.getProvisioning(key, serverUrl);

	if (!attempt)
		throw new CliError("No provisioning attempt is saved for this session.", "unknown_provisioning_session");

	if (attempt.phase === "cancelled")
		return {
			identity: "agent" as const,
			loggedOut: false,
			remoteRevocation: { attempted: false, status: "unavailable" as const },
		};

	if (!attempt.agentId && attempt.phase === "registering")
		throw new CliError(
			"Registration has an uncertain outcome and no saved runtime ID. Inspect the account before cleaning it up.",
			"registration_outcome_unknown",
		);

	const remoteRevocation = attempt.agentId
		? await revokeRemote(storage, attempt.agentId)
		: { attempted: false, status: "unavailable" as const };

	if (attempt.agentId && remoteRevocation.status !== "confirmed")
		throw new CliError(
			"Remote cleanup could not be confirmed. The attempt and credentials are preserved; retry logout.",
			"provisioning_cleanup_failed",
			undefined,
			{ agentId: attempt.agentId, remoteRevocation },
		);
	storage.cancelProvisioning(key, serverUrl);

	return { identity: "agent" as const, loggedOut: true, remoteRevocation };
}
