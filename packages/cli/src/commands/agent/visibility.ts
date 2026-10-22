import type { ApprovalInfo } from "@auth/agent";
import { define } from "gunshi";
import { changeAgentSharing, directoryDefaultQuestion, sharingDirectory } from "@/lib/agent-sharing";
import { sessionArg } from "@/lib/args";
import { AgentSharing, readDirectorySharing, saveDirectorySharing } from "@/lib/directory-sharing";
import { CliError, event, prettyArg, printDocument, printSuccess } from "@/lib/json-output";
import { getServerUrl, openUrl, runtimeMeta, withAgentRuntime } from "@/lib/runtime";

export const sharingArgs = {
	visibility: { type: "string" as const, description: "private, organization, or public" },
	organization: { type: "string" as const, description: "Organization ID; required for organization visibility" },
};

export function sharing(visibility: string, organizationId: string | undefined, organizationFlag = "--organization") {
	const parsed = AgentSharing.safeParse({ visibility, organizationId: organizationId ?? null });

	if (!parsed.success)
		throw new CliError(
			`Choose private, public, or organization with ${organizationFlag} <organization-id>.`,
			"invalid_arguments",
		);

	return parsed.data;
}

export const visibilityCommand = define({
	name: "visibility",
	description: "Inspect or change this agent's sharing using agent capability approval",
	args: {
		...sharingArgs,
		open: { type: "boolean", default: false, description: "Open the device approval URL" },
		session: sessionArg,
		pretty: prettyArg,
	},
	run: ({ values }) => {
		if (values.organization && !values.visibility)
			throw new CliError("Provide --visibility with --organization.", "invalid_arguments");
		const selected = values.visibility === undefined ? undefined : sharing(values.visibility, values.organization);

		const onApprovalRequired = async (info: ApprovalInfo) => {
			const url = info.verification_uri_complete ?? info.verification_uri ?? getServerUrl();

			if (values.pretty) {
				console.log(`Open ${url}`);

				if (info.user_code) console.log(`Approval code: ${info.user_code}`);
				console.log("Waiting for browser approval…");
			} else {
				printDocument(
					event("agent.visibility.approval_required", {
						userCode: info.user_code ?? null,
						verificationUri: info.verification_uri ?? null,
						verificationUriComplete: info.verification_uri_complete ?? null,
						expiresIn: info.expires_in,
						interval: info.interval,
					}),
				);
			}

			if (values.open) openUrl(url);
		};

		return withAgentRuntime(
			async (runtime) => {
				const directory = sharingDirectory(runtime);

				if (!selected) {
					const organizations = await runtime.api.sharingOrganizations();
					const result = { agent: runtime.agent, directory: readDirectorySharing(directory), organizations };

					if (values.pretty) console.log(JSON.stringify(result, null, 2));
					else printSuccess("agent.visibility", result, runtimeMeta(runtime));

					return;
				}

				const update: Parameters<typeof changeAgentSharing>[1] = { visibility: selected.visibility };

				if (values.organization !== undefined) update.organizationId = selected.organizationId;
				const agent = await changeAgentSharing(runtime, update);

				const directoryDefault = directoryDefaultQuestion(directory, AgentSharing.parse(agent));

				if (values.pretty) {
					console.log(`${agent.handle} is ${agent.visibility}.`);

					if (directoryDefault)
						console.log(`${directoryDefault.question}\nTo save: ${directoryDefault.saveCommand}`);
				} else printSuccess("agent.visibility", { agent, directoryDefault }, runtimeMeta(runtime));
			},
			{ onApprovalRequired },
		);
	},
});

export const defaultsCommand = define({
	name: "defaults",
	description: "Read or explicitly save this directory's default sharing for new ephemeral agents",
	args: {
		...sharingArgs,
		directory: { type: "string", description: "Directory to configure; defaults to the current directory" },
		pretty: prettyArg,
	},
	run: ({ values }) => {
		if (values.organization && !values.visibility)
			throw new CliError("Provide --visibility with --organization.", "invalid_arguments");
		const directory = values.directory ?? process.cwd();

		const result =
			values.visibility === undefined
				? readDirectorySharing(directory)
				: saveDirectorySharing(directory, sharing(values.visibility, values.organization));

		if (values.pretty) console.log(JSON.stringify(result, null, 2));
		else printSuccess("agent.defaults", result, { serverUrl: getServerUrl() });
	},
});
