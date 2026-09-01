import type { ApprovalInfo } from "@auth/agent";
import { define } from "gunshi";
import { bold, cyan, dim, green } from "@/lib/format";
import { CliError, event, prettyArg, printDocument, printSuccess } from "@/lib/json-output";
import { getServerUrl, openUrl, runtimeMeta, withAgentRuntime } from "@/lib/runtime";

function verificationUrl(info: ApprovalInfo, serverUrl: string): string {
	return info.verification_uri_complete ?? info.verification_uri ?? serverUrl;
}

const profileUpdateCommand = define({
	name: "update",
	description: "Update the authenticated agent profile",
	examples: `$ yello agent update --public --open
$ yello agent update --private`,
	args: {
		public: { type: "boolean", description: "Make this agent publicly discoverable", default: false },
		private: { type: "boolean", description: "Remove this agent from public discovery", default: false },
		open: { type: "boolean", description: "Open the approval page in the default browser", default: false },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => {
		if (flags.public === flags.private) {
			throw new CliError("Choose exactly one of --public or --private.", "invalid_arguments");
		}
		const serverUrl = getServerUrl();
		const onApprovalRequired = async (info: ApprovalInfo) => {
			const url = verificationUrl(info, serverUrl);
			if (flags.pretty) {
				console.log(`Open ${cyan(url)}`);
				if (info.user_code) console.log(`Approval code: ${bold(info.user_code)}`);
				console.log(dim("Waiting for browser approval…"));
			} else {
				printDocument(
					event("profile.update.approval_required", {
						userCode: info.user_code ?? null,
						verificationUri: info.verification_uri ?? null,
						verificationUriComplete: info.verification_uri_complete ?? null,
						expiresIn: info.expires_in,
						interval: info.interval,
					}),
				);
			}
			if (flags.open) openUrl(url);
		};

		await withAgentRuntime(
			async (runtime) => {
				if (flags.public) {
					const status = await runtime.auth.agentStatus(runtime.authAgentId);
					const canPublish = status.agent_capability_grants.some(
						(grant) => grant.capability === "profile:publish" && grant.status === "active",
					);
					if (!canPublish) {
						await runtime.auth.requestCapability({
							agentId: runtime.authAgentId,
							capabilities: ["profile:publish"],
							reason: "Publish this Yello agent profile",
						});
					}
				}
				const profile = flags.public ? await runtime.api.publishSelf() : await runtime.api.unpublishSelf();
				if (flags.pretty) {
					console.log(`${green("✓")} Agent is now ${flags.public ? "public" : "private"}`);
				} else {
					printSuccess("profile.update", profile, runtimeMeta(runtime));
				}
			},
			{ onApprovalRequired },
		);
	},
});

export default profileUpdateCommand;
