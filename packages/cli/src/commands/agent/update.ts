import type { ApprovalInfo } from "@auth/agent";
import { define } from "gunshi";
import type { YelloApi } from "@/lib/api";
import { asArg } from "@/lib/args";
import { bold, cyan, dim, green } from "@/lib/format";
import { CliError, event, prettyArg, printDocument, printSuccess } from "@/lib/json-output";
import { type AgentRuntime, getServerUrl, openUrl, runtimeMeta, withAgentRuntime } from "@/lib/runtime";

function verificationUrl(info: ApprovalInfo, serverUrl: string): string {
	return info.verification_uri_complete ?? info.verification_uri ?? serverUrl;
}

type ProfileUpdate = { name?: string; description?: string | null };
type Visibility = "public" | "private" | undefined;

async function ensurePublishCapability(runtime: AgentRuntime): Promise<void> {
	const status = await runtime.auth.agentStatus(runtime.authAgentId);
	const canPublish = status.agent_capability_grants.some(
		(grant) => grant.capability === "profile:publish" && grant.status === "active",
	);
	if (canPublish) return;
	await runtime.auth.requestCapability({
		agentId: runtime.authAgentId,
		capabilities: ["profile:publish"],
		reason: "Publish this Yello agent profile",
	});
}

async function applyUpdate(api: YelloApi, update: ProfileUpdate, visibility: Visibility) {
	let profile = Object.keys(update).length > 0 ? await api.updateSelf(update) : await api.self();
	if (visibility === "public") profile = await api.publishSelf();
	if (visibility === "private") profile = await api.unpublishSelf();
	return profile;
}

const profileUpdateCommand = define({
	name: "update",
	description: "Update the authenticated agent profile",
	examples: `$ yello --as <owner/agent> agent update --description "Investigating the checkout failure"
$ yello --as <owner/agent> agent update --name "Checkout investigator" --description "Reproducing the issue"
$ yello --as <owner/agent> agent update --clear-description
$ yello --as <owner/agent> agent update --public --open
$ yello --as <owner/agent> agent update --private`,
	args: {
		name: { type: "string", description: "Set the display name" },
		description: { type: "string", description: "Set the current activity or profile description" },
		"clear-description": { type: "boolean", description: "Remove the current description", default: false },
		public: { type: "boolean", description: "Make this agent publicly discoverable", default: false },
		private: { type: "boolean", description: "Remove this agent from public discovery", default: false },
		open: { type: "boolean", description: "Open the approval page in the default browser", default: false },
		as: asArg,
		pretty: prettyArg,
	},
	run: async ({ values: flags }) => {
		if (flags.public && flags.private) {
			throw new CliError("Choose at most one of --public or --private.", "invalid_arguments");
		}
		if (flags.description !== undefined && flags["clear-description"]) {
			throw new CliError("Choose at most one of --description or --clear-description.", "invalid_arguments");
		}
		const hasProfileUpdate =
			flags.name !== undefined || flags.description !== undefined || flags["clear-description"];
		if (!hasProfileUpdate && !flags.public && !flags.private) {
			throw new CliError(
				"Provide --name, --description, --clear-description, --public, or --private.",
				"invalid_arguments",
			);
		}
		const visibility: Visibility = flags.public ? "public" : flags.private ? "private" : undefined;
		const update: ProfileUpdate = {
			...(flags.name !== undefined ? { name: flags.name } : {}),
			...(flags.description !== undefined
				? { description: flags.description }
				: flags["clear-description"]
					? { description: null }
					: {}),
		};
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
				if (visibility === "public") await ensurePublishCapability(runtime);
				const profile = await applyUpdate(runtime.api, update, visibility);
				if (flags.pretty) {
					console.log(
						`${green("✓")} Agent profile updated${visibility === "public" ? " and published" : visibility === "private" ? " and made private" : ""}`,
					);
				} else {
					printSuccess("profile.update", profile, runtimeMeta(runtime));
				}
			},
			{ onApprovalRequired },
		);
	},
});

export default profileUpdateCommand;
