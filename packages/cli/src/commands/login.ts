import { defineCommand } from "@bunli/core";
import { AUTH_TOKEN_ENV, createApiClient } from "@yellobook/core";
import { bold, brand, cyan, dim, green } from "../lib/format.js";
import { CLIENT_ID, findProjectRoot, openUrl, SERVER_URL } from "../lib/runtime.js";

const loginCommand = defineCommand({
	name: "login",
	description: "Sign in via device authorization",
	handler: async () => {
		const api = createApiClient(SERVER_URL);

		if (api.hasStoredToken) {
			const user = await api.getMe();
			if (user) {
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
		const userCode =
			data.user_code.length === 8 && !data.user_code.includes("-")
				? `${data.user_code.slice(0, 4)}-${data.user_code.slice(4)}`
				: data.user_code;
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
					console.log(`  Active organization: ${bold(activeOrganization.name)}`);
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
	},
});

export default loginCommand;
