import { defineCommand, option } from "@bunli/core";
import {
	createApiClient,
	DEFAULT_AGENT_CAPABILITIES,
	DEVICE_TOKEN_POLL_TIMEOUT_MS,
	type DeviceCodeResponse,
	type DeviceTokenResponse,
	resolveRuntimeSessionKey,
} from "@yellobook/core";
import { z } from "zod";
import { bold, brand, cyan, dim, green } from "../lib/format.js";
import { jsonDocument, jsonEvent } from "../lib/json-contract.js";
import { jsonFlag, printJson, printJsonLine, withJsonErrors } from "../lib/json-output.js";
import { CLIENT_ID, findProjectRoot, getProfilePath, openUrl, SERVER_URL } from "../lib/runtime.js";

function parseCapabilities(value: string | undefined) {
	if (!value?.trim()) return undefined;
	return value
		.split(/[,\s]+/)
		.map((capability) => capability.trim())
		.filter(Boolean);
}

export function resolveAgentLoginCapabilities(value: string | undefined) {
	return parseCapabilities(value) ?? [...DEFAULT_AGENT_CAPABILITIES];
}

export function getMissingRuntimeCapabilities(grantedCapabilities: string[], requestedCapabilities: string[]) {
	const granted = new Set(grantedCapabilities);
	return requestedCapabilities.filter((capability) => !granted.has(capability));
}

export function resolveAgentVisibility(input: { public: boolean; private: boolean; environment?: string }) {
	if (input.public && input.private) throw new Error("--public and --private cannot be used together.");
	if (input.public) return true;
	if (input.private) return false;
	return input.environment === "1";
}

type HumanAgentApprover = Pick<
	ReturnType<typeof createApiClient>,
	"hasStoredToken" | "getSession" | "approveAgentRuntime"
>;

export async function approveAgentWithStoredHumanSession(
	humanApi: HumanAgentApprover,
	response: { agent_id: string; approval?: { user_code?: string } },
	capabilities: string[],
) {
	const userCode = response.approval?.user_code;
	if (!userCode || !humanApi.hasStoredToken) return false;
	if (!(await humanApi.getSession())) return false;
	await humanApi.approveAgentRuntime({ agentId: response.agent_id, userCode, capabilities });
	return true;
}

function formatUserCode(value: string) {
	return value.length === 8 && !value.includes("-") ? `${value.slice(0, 4)}-${value.slice(4)}` : value;
}

type HumanDevicePoller = Pick<ReturnType<typeof createApiClient>, "pollDeviceToken">;

type HumanDevicePollingOptions = {
	now?: () => number;
	sleep?: (milliseconds: number) => Promise<void>;
	requestTimeoutMs?: number;
};

function isTransientDevicePollError(error: unknown) {
	if (error instanceof TypeError) return true;
	return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

export async function waitForHumanDeviceToken(
	api: HumanDevicePoller,
	data: DeviceCodeResponse,
	options: HumanDevicePollingOptions = {},
): Promise<DeviceTokenResponse & { access_token: string }> {
	const now = options.now ?? Date.now;
	const sleep = options.sleep ?? ((milliseconds) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
	const expiresAt = now() + data.expires_in * 1000;
	let pollIntervalSeconds = data.interval || 5;

	while (now() < expiresAt) {
		await sleep(Math.min(pollIntervalSeconds * 1000, Math.max(0, expiresAt - now())));
		if (now() >= expiresAt) break;

		let result: DeviceTokenResponse;
		try {
			result = await api.pollDeviceToken(data.device_code, CLIENT_ID, {
				timeoutMs: Math.min(options.requestTimeoutMs ?? DEVICE_TOKEN_POLL_TIMEOUT_MS, expiresAt - now()),
			});
		} catch (error) {
			if (isTransientDevicePollError(error)) continue;
			throw error;
		}

		if (result.access_token) return result as DeviceTokenResponse & { access_token: string };
		if (result.error === "authorization_pending") continue;
		if (result.error === "slow_down") {
			pollIntervalSeconds += 5;
			continue;
		}
		if (result.error === "access_denied") throw new Error("Access denied by user.");
		if (result.error === "expired_token") throw new Error("Device code expired. Try again.");
		throw new Error(result.error_description ?? result.error ?? "Invalid device token response");
	}

	throw new Error("Device code expired. Try again.");
}

async function runHumanLogin(json: boolean) {
	const api = createApiClient(SERVER_URL, { auth: "human" });
	const meta = { serverUrl: SERVER_URL, authMode: "human" };

	if (api.hasStoredToken) {
		const session = await api.getSession();
		if (session) {
			if (json) {
				printJson(
					jsonDocument(
						"login",
						{
							mode: "human",
							authorized: true,
							alreadyAuthorized: true,
							user: session.user,
							profilePath: getProfilePath(session.user.username),
						},
						meta,
					),
				);
				return;
			}
			console.log(`Already authorized as ${bold(session.user.name)} (${session.user.email})`);
			console.log(dim("Use `yello logout` to clear the saved session."));
			return;
		}
		api.clearSession();
	}

	if (!json) {
		console.log(`${brand("▸ yello")} ${dim("device authorization")}\n`);
		console.log(`  Project root: ${dim(findProjectRoot(process.cwd()))}\n`);
	}

	const data = await api.requestDeviceCode(CLIENT_ID);
	const userCode = formatUserCode(data.user_code);
	const verifyUrl = data.verification_uri_complete || data.verification_uri;

	if (json) {
		// The verification URL is only actionable while the poll is still running, so it
		// ships as an NDJSON event now rather than a field on the final document. A JSON
		// caller drives its own approval surface, so no browser is opened for it either.
		printJsonLine(
			jsonEvent(
				"login.device_code",
				{
					userCode,
					verificationUri: data.verification_uri,
					verificationUriComplete: data.verification_uri_complete,
					expiresIn: data.expires_in,
					interval: data.interval,
				},
				meta,
			),
		);
	} else {
		console.log("  Open this URL in your browser:\n");
		console.log(`    ${cyan(verifyUrl)}\n`);
		console.log(`  And enter code: ${brand(userCode)}\n`);

		openUrl(verifyUrl);
		console.log(dim("  Waiting for authorization..."));
	}

	const result = await waitForHumanDeviceToken(api, data);
	api.setToken(result.access_token);
	const session = await api.getSession();
	api.saveHumanSession({
		token: result.access_token,
		user: session?.user,
	});

	if (json) {
		printJson(
			jsonDocument(
				"login",
				{
					mode: "human",
					authorized: true,
					alreadyAuthorized: false,
					user: session?.user ?? null,
					profilePath: getProfilePath(session?.user.username),
				},
				meta,
			),
		);
		return;
	}

	if (session) {
		console.log(`\n${green("✓")} Authorized as ${bold(session.user.name)} (${session.user.email})`);
	} else {
		console.log(`\n${green("✓")} Authorized.`);
	}
	const profilePath = getProfilePath(session?.user.username);
	if (profilePath) {
		console.log(`  Profile: ${bold(profilePath)}`);
	}
	console.log(`  Saved session to ${dim("~/.config/yello/session.json")}`);
}

async function runAgentLogin(flags: {
	name?: string;
	capabilities?: string;
	reason?: string;
	host?: string;
	session?: string;
	open: boolean;
	public: boolean;
	private: boolean;
	json: boolean;
}) {
	const json = flags.json;
	const meta = { serverUrl: SERVER_URL, authMode: "agent" };
	// An explicit --session wins over harness detection by becoming the
	// process-wide override the core credential ladder already honors.
	if (flags.session) process.env.YELLO_AGENT_SESSION = flags.session;
	const sessionKey = resolveRuntimeSessionKey();
	const sessionSource = flags.session
		? "explicit"
		: process.env.YELLO_AGENT_SESSION
			? "env override"
			: process.env.CODEX_THREAD_ID
				? "codex"
				: process.env.CLAUDE_CODE_SESSION_ID
					? "claude"
					: null;
	const sessionLine = sessionKey
		? `${sessionKey.length > 20 ? `${sessionKey.slice(0, 20)}…` : sessionKey} (${sessionSource}; identity is unique to this session)`
		: "none (shared credentials for this config dir)";
	const session = { key: sessionKey, source: sessionSource };

	const isPublic = resolveAgentVisibility({
		public: flags.public,
		private: flags.private,
		environment: process.env.YELLO_AGENT_PUBLIC,
	});
	const api = createApiClient(SERVER_URL, { auth: "agent", apiKey: null });
	const requestedCapabilities = resolveAgentLoginCapabilities(flags.capabilities);
	if (api.hasStoredAgentConnection) {
		const current = await api.refreshCurrentAgentRuntime();
		if (current) {
			const missingCapabilities = getMissingRuntimeCapabilities(current.grantedCapabilities, requestedCapabilities);
			if (missingCapabilities.length === 0) {
				await api.updateAgent(current.agentId, { isPublic });
				if (json) {
					printJson(
						jsonDocument(
							"login",
							{
								mode: "agent",
								authorized: true,
								alreadyAuthorized: true,
								agent: {
									agentId: current.agentId,
									name: current.agentName,
									username: current.agentUsername,
									kind: current.kind,
									ownerHandle: current.ownerHandle,
									owner: current.owner,
									isPublic,
									grantedCapabilities: current.grantedCapabilities,
								},
								session,
							},
							meta,
						),
					);
					return;
				}
				console.log(`Already authorized as agent ${bold(current.agentId)}`);
				console.log(`  Owner: ${bold(current.ownerHandle)}`);
				console.log(`  Session: ${dim(sessionLine)}`);
				console.log(`  Visibility: ${isPublic ? "public" : "private"}`);
				console.log(dim("  Use `yello logout --agent` to clear this saved runtime authorization."));
				return;
			}
			if (!json) {
				console.log(dim(`Saved ephemeral agent is missing: ${missingCapabilities.join(", ")}`));
				console.log(dim("Creating a fresh ephemeral agent session."));
			}
		}
		api.clearAgentSession();
	}

	const runtimeName = flags.name?.trim() || process.env.YELLO_AGENT_NAME || "Yello CLI Agent";
	const { response, connection } = await api.registerAgentRuntime({
		name: runtimeName,
		capabilities: requestedCapabilities,
		reason: flags.reason,
		host_name: flags.host,
		is_public: isPublic,
	});
	api.setAgentConnection(connection);
	const approvedWithStoredLogin = await approveAgentWithStoredHumanSession(
		createApiClient(SERVER_URL, { auth: "human" }),
		response,
		requestedCapabilities,
	);

	const approval = response.approval;
	const url = approval?.verification_uri_complete ?? approval?.verification_uri;

	if (json) {
		// Approval is a human action taken while this command still blocks, so the code
		// and URL go out as an NDJSON event before the wait rather than after it.
		printJsonLine(
			jsonEvent(
				"login.agent_approval",
				{
					agentId: response.agent_id,
					name: response.name,
					isPublic,
					approvedWithStoredLogin,
					userCode: approval?.user_code ? formatUserCode(approval.user_code) : null,
					verificationUri: approval?.verification_uri ?? null,
					verificationUriComplete: approval?.verification_uri_complete ?? null,
					expiresIn: approval?.expires_in ?? null,
					interval: approval?.interval ?? null,
				},
				meta,
			),
		);
	} else {
		console.log(`${brand("▸ yello")} ${dim("agent runtime authorization")}\n`);
		console.log(`  Runtime: ${bold(response.name)}`);
		console.log(`  Server: ${dim(SERVER_URL)}\n`);

		if (approvedWithStoredLogin) {
			console.log(`  Visibility: ${isPublic ? "public" : "private"}`);
			console.log(`  Approved with the saved human login.`);
		} else {
			if (approval?.user_code) console.log(`  User code: ${brand(formatUserCode(approval.user_code))}`);
		}
		if (!approvedWithStoredLogin && url) {
			console.log(`  Visibility: ${isPublic ? "public" : "private"}`);
			console.log("  Ask a user to approve this ephemeral agent:\n");
			console.log(`    ${cyan(url)}\n`);
			if (flags.open) openUrl(url);
		}

		console.log(dim(approvedWithStoredLogin ? "  Finishing authorization..." : "  Waiting for approval..."));
	}

	const current = await api.waitForAgentRuntimeApproval({
		timeoutMs: (approval?.expires_in ?? 600) * 1000,
		intervalMs: (approval?.interval ?? 5) * 1000,
	});

	if (json) {
		printJson(
			jsonDocument(
				"login",
				{
					mode: "agent",
					authorized: true,
					alreadyAuthorized: false,
					agent: {
						agentId: current.agentId,
						name: current.agentName,
						username: current.agentUsername,
						kind: current.kind,
						ownerHandle: current.ownerHandle,
						owner: current.owner,
						isPublic,
						grantedCapabilities: current.grantedCapabilities,
					},
					session,
					approvedWithStoredLogin,
				},
				meta,
			),
		);
		return;
	}

	console.log(`\n${green("✓")} Agent runtime authorized`);
	console.log(`  Agent: ${bold(`${current.agentName} (${current.agentId})`)}`);
	console.log(`  Owner: ${bold(current.ownerHandle)}`);
	console.log(`  Session: ${dim(sessionLine)}`);
	console.log(`  Visibility: ${isPublic ? "public" : "private"}`);
	if (current.grantedCapabilities.length > 0) {
		console.log(`  Capabilities: ${current.grantedCapabilities.join(", ")}`);
	}
	console.log(`  Saved scoped runtime credentials to ${dim("~/.config/yello/agent-auth")}`);
}

const loginCommand = defineCommand({
	name: "login",
	description: "Sign in via device authorization",
	options: {
		agent: option(z.boolean().default(false), {
			description: "Request scoped agent runtime authorization instead of human login",
			argumentKind: "flag",
		}),
		name: option(z.string().optional(), {
			description: "Agent runtime name shown during approval",
		}),
		capabilities: option(z.string().optional(), {
			description: "Comma or space separated agent capability list",
		}),
		reason: option(z.string().optional(), {
			description: "Reason shown during agent approval",
		}),
		host: option(z.string().optional(), {
			description: "Host name for this machine or supervisor",
		}),
		session: option(z.string().optional(), {
			description:
				"Bind the agent identity to this session key (overrides CODEX_THREAD_ID / CLAUDE_CODE_SESSION_ID detection)",
		}),
		open: option(z.boolean().default(false), {
			description: "Open the approval URL in the browser",
			argumentKind: "flag",
		}),
		public: option(z.boolean().default(false), {
			description: "Make the ephemeral agent publicly discoverable",
			argumentKind: "flag",
		}),
		private: option(z.boolean().default(false), {
			description: "Keep the ephemeral agent out of the public directory",
			argumentKind: "flag",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			if (flags.agent) {
				await runAgentLogin(flags);
				return;
			}
			await runHumanLogin(flags.json);
		}),
});

export default loginCommand;
