import { define } from "gunshi";
import {
	type AuthorizationOptions,
	authorizeAgent,
	printAuthorized,
	resolveCapabilities,
	reuseBoundIdentity,
} from "@/lib/agent-authorization";
import { revokeRemote } from "@/lib/agent-revocation";
import { acquireLoginLease, FileAgentStorage } from "@/lib/agent-storage";
import { asArg } from "@/lib/args";
import { bold, cyan, dim, green } from "@/lib/format";
import { lookupAgentWithHumanSession } from "@/lib/human-agent-bootstrap";
import { createHumanAuthClient, HUMAN_DEVICE_CLIENT_ID, humanAuthError, pollForHumanToken } from "@/lib/human-auth";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { CliError, event, prettyArg, printDocument, success } from "@/lib/json-output";
import { type AgentHandle, getServerUrl, invocationHandle, openUrl } from "@/lib/runtime";

type LoginFlags = {
	capability?: string[];
	reason?: string;
	headless: boolean;
	open: boolean;
	pretty: boolean;
};

/**
 * Fail before the browser opens when the human session can already tell that
 * the handle does not name a persistent agent it owns.
 */
async function assertBindable(serverUrl: string, handle: AgentHandle): Promise<void> {
	const lookup = await lookupAgentWithHumanSession(serverUrl, handle.owner, handle.username);
	if (!lookup.available) return;
	if (!lookup.found) {
		throw new CliError(
			`${handle.handle} does not exist. Create a persistent agent in the dashboard, or run \`yello agent create\` for a new ephemeral one.`,
			"agent_not_found",
			undefined,
			{ handle: handle.handle },
		);
	}
	if (lookup.kind !== "persistent") {
		throw new CliError(
			`${handle.handle} is an ephemeral agent bound to another runtime. Only persistent agents accept a new login.`,
			"not_persistent",
			undefined,
			{ handle: handle.handle },
		);
	}
}

async function runAgentLogin(handle: AgentHandle, flags: LoginFlags): Promise<void> {
	const serverUrl = getServerUrl();
	const options: AuthorizationOptions = {
		command: "login",
		serverUrl,
		storage: new FileAgentStorage(),
		capabilities: resolveCapabilities(flags.capability),
		reason: flags.reason,
		open: flags.open,
		pretty: flags.pretty,
	};
	const releaseLoginLease = acquireLoginLease(handle.handle, serverUrl);
	try {
		if (await reuseBoundIdentity(options, handle)) return;
		await assertBindable(serverUrl, handle);
		// A runtime the server no longer honors for this handle stays on disk until
		// the replacement is bound, then is revoked as cleanup.
		const displaced = options.storage.getIdentity(handle.handle, serverUrl);
		const authorized = await authorizeAgent(options, { mode: "bind", handle });
		if (displaced && displaced.agentId !== authorized.agentId) {
			try {
				await revokeRemote(options.storage, displaced.agentId);
			} finally {
				await options.storage.deleteAgentConnection(displaced.agentId);
			}
		}
		printAuthorized(options, authorized);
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

function assertLoginFlags(flags: LoginFlags, handle: AgentHandle | undefined): void {
	if (handle) {
		if (flags.headless) {
			throw new CliError(
				"--headless is only available for human login; omit it or remove --as.",
				"invalid_arguments",
			);
		}
		return;
	}
	const agentFlags = [
		flags.capability?.length ? "--capability" : null,
		flags.reason ? "--reason" : null,
		flags.open ? "--open" : null,
	].filter((flag): flag is string => flag !== null);
	if (agentFlags.length > 0) {
		throw new CliError(`${agentFlags.join(", ")} require --as <owner/agent>.`, "invalid_arguments");
	}
}

async function runLogin(flags: LoginFlags): Promise<void> {
	const handle = invocationHandle();
	assertLoginFlags(flags, handle);
	if (handle) return runAgentLogin(handle, flags);
	return runHumanLogin(flags);
}

const loginCommand = define({
	name: "login",
	description: "Authorize the human session, or bind this runtime to a persistent agent",
	examples: `$ yello login
$ yello login --headless
$ yello --as tony/front-desk login --open
$ yello --as tony/front-desk login --capability chats:send --reason "Answer the front desk"`,
	args: {
		capability: {
			type: "string",
			multiple: true,
			description: "Additional capability (repeat to replace optional workflow defaults)",
		},
		reason: { type: "string", description: "Why this runtime needs access" },
		headless: { type: "boolean", description: "Do not open the human authorization page", default: false },
		open: { type: "boolean", description: "Open the approval page in the default browser", default: false },
		as: asArg,
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => runLogin(flags),
});

export default loginCommand;
