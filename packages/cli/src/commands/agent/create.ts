import { define } from "gunshi";
import { z } from "zod";
import { acquireLoginLease, FileAgentStorage, resolveSessionKey } from "@/lib/agent-storage";
import { cancelProvisioning, provisionAssignedAgent } from "@/lib/assigned-agent";
import { getHumanSession } from "@/lib/human-agent-bootstrap";
import { CliError, prettyArg, printSuccess } from "@/lib/json-output";
import { recoveryCommand } from "@/lib/recovery-command";
import { type AgentRuntime, getServerUrl } from "@/lib/runtime";

export { type AssignedAgentResult, provisionAssignedAgent as createAssignedAgent } from "@/lib/assigned-agent";

/** Check the existing bootstrap authorization before creating a swarm. */
export async function preflightAssignedAgent(runtime: AgentRuntime): Promise<void> {
	const session = await getHumanSession(runtime.serverUrl);

	if (!session)
		throw new CliError("Run yello login before creating worker identities.", "frictionless_agent_required");

	if (session.user.id !== runtime.agent.userId)
		throw new CliError("The human login must own the coordinator's identity.", "not_owned");
}

async function cancelAttempt(attemptId: string) {
	const key = resolveSessionKey(attemptId).key;
	const serverUrl = getServerUrl();
	const release = acquireLoginLease(key, serverUrl);

	try {
		return await cancelProvisioning(new FileAgentStorage(), serverUrl, key);
	} catch (error) {
		if (!(error instanceof CliError) || error.code !== "provisioning_cleanup_failed") throw error;
		const retry = recoveryCommand(["agent", "create", "--resume", attemptId, "--cancel"], serverUrl);
		throw new CliError(
			`Remote cleanup could not be confirmed. The attempt and credentials are preserved. Retry with: ${retry}`,
			error.code,
			error.status,
			{ ...z.record(z.string(), z.json()).safeParse(error.details).data, attemptId, recoveryCommand: retry },
		);
	} finally {
		release();
	}
}

const createCommand = define({
	name: "create",
	description: "Create an assigned ephemeral agent using your human login",
	examples: `$ yello agent create --name "Research assistant"
$ yello agent create --name "Coordinator" --username coordinator`,
	args: {
		name: { type: "string", description: "Display name" },
		username: { type: "string", description: "Agent username; generated from the display name when omitted" },
		resume: { type: "string", description: "Resume the returned provisioning attempt ID" },
		cancel: { type: "boolean", default: false, description: "Cancel the attempt specified by --resume" },
		pretty: prettyArg,
	},
	run: async ({ values }) => {
		if (values.resume && (values.name !== undefined || values.username !== undefined))
			throw new CliError("A resumed attempt cannot change its name or username.", "invalid_arguments");

		if (
			values.resume &&
			!new FileAgentStorage().getProvisioning(resolveSessionKey(values.resume).key, getServerUrl())
		)
			throw new CliError(
				"Provisioning attempt not found. Use the attempt ID returned by agent create.",
				"unknown_provisioning_session",
			);

		if (values.cancel) {
			if (!values.resume) throw new CliError("--cancel requires --resume <attempt-id>.", "invalid_arguments");
			const result = await cancelAttempt(values.resume);

			if (values.pretty) console.log("Provisioning attempt cancelled.");
			else printSuccess("agent.create.cancel", result);

			return;
		}

		await provisionAssignedAgent({ ...values, session: values.resume });
	},
});

export default createCommand;
