import { define } from "gunshi";
import { bold, dim, printTable } from "@/lib/format";
import { createHumanAuthClient, humanAuthError } from "@/lib/human-auth";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { resolveCommandIdentity } from "@/lib/identity";
import { CliError, prettyArg, printSuccess } from "@/lib/json-output";
import { getServerUrl, runtimeMeta, withAgentRuntime } from "@/lib/runtime";

async function runHumanWhoami(pretty: boolean): Promise<void> {
	const serverUrl = getServerUrl();
	const storage = new FileHumanCredentialStorage();
	if (!storage.get(serverUrl)) {
		throw new CliError("Not authorized as a human. Run `yello login`.", "not_authenticated");
	}
	const authClient = createHumanAuthClient(storage, serverUrl);
	let result: Awaited<ReturnType<typeof authClient.getSession>>;
	try {
		result = await authClient.getSession();
	} catch (error) {
		throw humanAuthError(error, "Unable to load the human session.");
	}
	if (result.error) throw humanAuthError(result.error, "Unable to load the human session.");
	if (!result.data) {
		storage.delete(serverUrl);
		throw new CliError("Human authorization expired or was revoked. Run `yello login` again.", "auth_expired");
	}
	const data = {
		identity: "human" as const,
		user: result.data.user,
		auth: { expiresAt: result.data.session.expiresAt },
	};
	if (!pretty) return printSuccess("whoami", data, { serverUrl });
	printTable([
		["Name", result.data.user.name],
		["Email", result.data.user.email],
		["Username", result.data.user.username ?? ""],
		["User ID", result.data.user.id],
		["Session expires", new Date(result.data.session.expiresAt).toISOString()],
	]);
}

async function runAgentWhoami(pretty: boolean): Promise<void> {
	return withAgentRuntime(async (runtime) => {
		const status = await runtime.auth.agentStatus(runtime.authAgentId);
		const capabilities = status.agent_capability_grants
			.filter((grant) => grant.status === "active")
			.map((grant) => grant.capability);
		const data = {
			identity: "agent" as const,
			agent: runtime.agent,
			auth: {
				status: status.status,
				mode: status.mode,
				expiresAt: status.expires_at ?? null,
				capabilities,
			},
		};
		if (!pretty) return printSuccess("whoami", data, runtimeMeta(runtime));
		printTable([
			["Name", runtime.agent.name],
			["Username", runtime.agent.username],
			["Agent ID", runtime.agent.id],
			["Kind", runtime.agent.kind],
			["Status", status.status],
		]);
		console.log(`\n${bold("Capabilities")}`);
		if (capabilities.length === 0) console.log(dim("  none"));
		else for (const capability of capabilities) console.log(`  ${capability}`);
	});
}

const whoamiCommand = define({
	name: "whoami",
	description: "Show the current human or agent identity",
	args: {
		agent: { type: "boolean", description: "Show the current agent profile and capabilities", default: false },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) =>
		resolveCommandIdentity(flags.agent) === "agent" ? runAgentWhoami(flags.pretty) : runHumanWhoami(flags.pretty),
});

export default whoamiCommand;
