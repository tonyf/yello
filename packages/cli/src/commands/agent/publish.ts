import { define } from "gunshi";
import { sessionArg } from "@/lib/args";
import { CliError, event, prettyArg, printDocument, printSuccess } from "@/lib/json-output";
import { type AgentRuntime, openUrl, runtimeMeta, withAgentRuntime } from "@/lib/runtime";

export default define({
	name: "publish",
	description: "Request owner device approval to make this agent public",
	args: {
		open: { type: "boolean", default: false, description: "Open the device approval URL" },
		session: sessionArg,
		pretty: prettyArg,
	},
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const print = (data: unknown) =>
				values.pretty
					? console.log(JSON.stringify(data, null, 2))
					: printSuccess("agent.publish", data, runtimeMeta(runtime));
			const start = await runtime.api.startPublication();
			if (start.alreadyPublic) {
				return print({ changed: false, profile: start.profile, publicUrl: start.publicUrl });
			}
			runtime.assertCurrent();
			if (values.pretty)
				console.log(
					`Open ${start.verificationUriComplete}\nApproval code: ${start.userCode}\nWaiting for the owner's approval…`,
				);
			else
				printDocument(
					event("agent.publish.approval_required", {
						...start,
						target: {
							profileId: runtime.agent.id,
							runtimeId: runtime.authAgentId,
							handle: runtime.agent.handle,
							serverUrl: runtime.serverUrl,
						},
					}),
				);
			if (values.open) openUrl(start.verificationUriComplete);
			await waitForApproval(runtime, start);
			runtime.assertCurrent();
			try {
				return print(await runtime.api.publishSelf(start.requestId));
			} catch (error) {
				if (error instanceof CliError && error.status && error.status < 500) throw error;
				throw new CliError(
					"The publication outcome is uncertain. Run agent publish again to check current visibility before requesting approval.",
					"publication_outcome_unknown",
				);
			}
		}),
});

async function waitForApproval(
	runtime: AgentRuntime,
	start: { expiresIn: number; interval: number; requestId: string },
) {
	const deadline = performance.now() + start.expiresIn * 1000;
	for (;;) {
		const remaining = deadline - performance.now();
		if (remaining <= 0)
			throw new CliError("Publication approval expired. Run agent publish again.", "publication_approval_expired");
		await Bun.sleep(Math.min(start.interval * 1000, remaining));
		runtime.assertCurrent();
		const status = await runtime.api.publicationStatus(start.requestId);
		if (status.status === "denied") throw new CliError("The owner denied publication.", "publication_denied");
		if (status.status === "approved") break;
		if (status.status !== "pending")
			throw new CliError(
				"Publication request is no longer pending. Check agent whoami before retrying.",
				"publication_request_resolved",
			);
	}
}
