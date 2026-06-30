import { defineCommand, option } from "@bunli/core";
import { AUTH_TOKEN_ENV, createApiClient, DEFAULT_AGENT_CAPABILITIES } from "@yellobook/core";
import { z } from "zod";
import { bold, brand, cyan, dim, green } from "../lib/format.js";
import { CLIENT_ID, findProjectRoot, getOrganizationProfilePath, openUrl, SERVER_URL } from "../lib/runtime.js";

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

function formatUserCode(value: string) {
	return value.length === 8 && !value.includes("-") ? `${value.slice(0, 4)}-${value.slice(4)}` : value;
}

async function runHumanLogin() {
	const api = createApiClient(SERVER_URL);

	if (api.hasStoredToken) {
		const user = await api.getMe();
		if (user) {
			if (api.authSource === "env" && user.role === "agent") {
				console.log(`${AUTH_TOKEN_ENV} is set for agent API-key authorization.`);
				console.log(dim(`Unset ${AUTH_TOKEN_ENV} before running human device login.`));
				return;
			}
			console.log(`Already authorized as ${bold(user.name)} (${user.email})`);
			const clearHint =
				api.authSource === "env"
					? `Use \`unset ${AUTH_TOKEN_ENV}\` to clear this shell's authorization.`
					: "Use `yello logout` to clear the saved session.";
			console.log(dim(clearHint));
			return;
		}
		if (api.authSource !== "env") api.clearSession();
	}

	console.log(`${brand("▸ yello")} ${dim("device authorization")}\n`);
	console.log(`  Project root: ${dim(findProjectRoot(process.cwd()))}\n`);

	const data = await api.requestDeviceCode(CLIENT_ID);
	const userCode = formatUserCode(data.user_code);
	const verifyUrl = data.verification_uri_complete || data.verification_uri;

	console.log("  Open this URL in your browser:\n");
	console.log(`    ${cyan(verifyUrl)}\n`);
	console.log(`  And enter code: ${brand(userCode)}\n`);

	openUrl(verifyUrl);
	console.log(dim("  Waiting for authorization..."));

	let pollInterval = data.interval || 5;
	while (true) {
		await new Promise((resolve) => setTimeout(resolve, pollInterval * 1000));
		const result = await api.pollDeviceToken(data.device_code, CLIENT_ID);

		if (result.access_token) {
			api.setToken(result.access_token);
			const session = await api.getSession();
			const orgs = session ? await api.listOrganizations() : [];
			const activeOrganization = orgs[0] ?? null;
			if (session) {
				if (session.user.role === "agent") {
					api.clearSession();
					throw new Error(
						"Device-code user login cannot save an agent identity. Run `yello login --agent` instead.",
					);
				}
				api.saveHumanSession({
					token: result.access_token,
					user: session.user,
					activeOrganization,
				});
				console.log(`\n${green("✓")} Authorized as ${bold(session.user.name)} (${session.user.email})`);
			} else {
				console.log(`\n${green("✓")} Authorized.`);
			}
			if (activeOrganization) {
				const profilePath = getOrganizationProfilePath(activeOrganization);
				if (profilePath) console.log(`  Profile: ${bold(profilePath)}`);
			}
			console.log(`  Saved session to ${dim("~/.config/yello/session.json")}`);
			return;
		}

		if (!result.error || result.error === "authorization_pending") continue;
		if (result.error === "slow_down") {
			pollInterval += 5;
			continue;
		}
		if (result.error === "access_denied") throw new Error("Access denied by user.");
		if (result.error === "expired_token") throw new Error("Device code expired. Try again.");
		throw new Error(result.error_description ?? result.error);
	}
}

async function runAgentLogin(flags: {
	name?: string;
	capabilities?: string;
	reason?: string;
	host?: string;
	open: boolean;
}) {
	const api = createApiClient(SERVER_URL, { auth: "agent" });
	const requestedCapabilities = resolveAgentLoginCapabilities(flags.capabilities);
	if (api.hasStoredAgentConnection) {
		const current = await api.refreshCurrentAgentRuntime();
		if (current) {
			const missingCapabilities = getMissingRuntimeCapabilities(current.grantedCapabilities, requestedCapabilities);
			if (missingCapabilities.length === 0) {
				console.log(`Already authorized as agent ${bold(current.yelloAgentUserId)}`);
				console.log(`  Owner: ${bold(current.organization.name)}`);
				console.log(dim("  Use `yello logout --agent` to clear this saved runtime authorization."));
				return;
			}
			console.log(dim(`Saved agent runtime is missing: ${missingCapabilities.join(", ")}`));
			console.log(dim("Requesting a fresh scoped runtime authorization."));
			api.clearAgentSession();
		} else {
			api.clearAgentSession();
		}
	}

	const runtimeName = flags.name?.trim() || process.env.YELLO_AGENT_NAME || "Yello CLI Agent";
	const { response, connection } = await api.registerAgentRuntime({
		name: runtimeName,
		capabilities: requestedCapabilities,
		reason: flags.reason,
		host_name: flags.host,
	});
	api.setAgentConnection(connection);

	console.log(`${brand("▸ yello")} ${dim("agent runtime authorization")}\n`);
	console.log(`  Runtime: ${bold(response.name)}`);
	console.log(`  Server: ${dim(SERVER_URL)}\n`);

	const approval = response.approval;
	const url = approval?.verification_uri_complete ?? approval?.verification_uri;
	if (approval?.user_code) console.log(`  User code: ${brand(formatUserCode(approval.user_code))}`);
	if (url) {
		console.log("  Ask a user to approve this agent runtime:\n");
		console.log(`    ${cyan(url)}\n`);
		if (flags.open) openUrl(url);
	}

	console.log(dim("  Waiting for approval..."));
	const current = await api.waitForAgentRuntimeApproval({
		timeoutMs: (approval?.expires_in ?? 600) * 1000,
		intervalMs: (approval?.interval ?? 5) * 1000,
	});

	console.log(`\n${green("✓")} Agent runtime authorized`);
	console.log(`  Agent user: ${bold(current.yelloAgentUserId)}`);
	console.log(`  Owner: ${bold(current.organization.name)}`);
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
		open: option(z.boolean().default(false), {
			description: "Open the approval URL in the browser",
			argumentKind: "flag",
		}),
	},
	handler: async ({ flags }) => {
		if (flags.agent) {
			await runAgentLogin(flags);
			return;
		}
		await runHumanLogin();
	},
});

export default loginCommand;
