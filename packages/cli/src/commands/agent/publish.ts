import type { ApprovalInfo } from "@auth/agent";
import { define } from "gunshi";
import { z } from "zod";
import { directoryDefaultQuestion, sharingDirectory } from "@/lib/agent-sharing";
import { sessionArg } from "@/lib/args";
import { event, prettyArg, printDocument, printSuccess } from "@/lib/json-output";
import { getServerUrl, openUrl, runtimeMeta, withAgentRuntime } from "@/lib/runtime";

export default define({
	name: "publish",
	description: "Make this agent public, requesting publication capability approval when needed",
	args: {
		open: { type: "boolean", default: false, description: "Open the device approval URL" },
		session: sessionArg,
		pretty: prettyArg,
	},
	run: ({ values }) => {
		const onApprovalRequired = async (info: ApprovalInfo) => {
			const url = info.verification_uri_complete ?? info.verification_uri ?? getServerUrl();

			if (values.pretty) {
				console.log(`Open ${url}`);

				if (info.user_code) console.log(`Approval code: ${info.user_code}`);
				console.log("Waiting for browser approval…");
			} else {
				printDocument(
					event("agent.publish.approval_required", {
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
				const status = await runtime.auth.agentStatus(runtime.authAgentId);

				if (
					!status.agent_capability_grants.some(
						(grant) =>
							grant.capability === "profile:publish" &&
							grant.status === "active" &&
							(!("expires_at" in grant) ||
								Date.parse(z.string().safeParse(grant.expires_at).data ?? "") > Date.now()),
					)
				) {
					runtime.assertCurrent();
					await runtime.auth.requestCapability({
						agentId: runtime.authAgentId,
						capabilities: ["profile:publish"],
						reason: "Publish this Yello agent profile",
					});
				}

				runtime.assertCurrent();
				const profile = await runtime.api.publishSelf();

				const directoryDefault = directoryDefaultQuestion(
					sharingDirectory(runtime),
					{ visibility: "public", organizationId: profile.organizationId },
					runtime.serverUrl,
				);

				if (values.pretty) {
					console.log(`${runtime.agent.handle} is public.`);

					if (directoryDefault)
						console.log(`${directoryDefault.question}\nTo save: ${directoryDefault.saveCommand}`);
				} else printSuccess("agent.publish", { ...profile, directoryDefault }, runtimeMeta(runtime));
			},
			{ onApprovalRequired },
		);
	},
});
