import { define } from "gunshi";
import { provisionAssignedAgent } from "@/lib/assigned-agent";
import { getHumanSession } from "@/lib/human-agent-bootstrap";
import { CliError, prettyArg } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";

export { type AssignedAgentResult, provisionAssignedAgent as createAssignedAgent } from "@/lib/assigned-agent";

/** Check the existing bootstrap authorization before creating a swarm. */
export async function preflightAssignedAgent(runtime: AgentRuntime): Promise<void> {
	const session = await getHumanSession(runtime.serverUrl);
	if (!session)
		throw new CliError("Run yello login before creating worker identities.", "frictionless_agent_required");
	if (session.user.id !== runtime.agent.userId)
		throw new CliError("The human login must own the coordinator's identity.", "not_owned");
}

const createCommand = define({
	name: "create",
	description: "Create an assigned ephemeral agent using your human login",
	examples: `$ yello agent create --name "Research assistant"
$ yello agent create --name "Coordinator" --username coordinator`,
	args: {
		name: { type: "string", description: "Display name" },
		username: { type: "string", description: "Agent username; generated from the display name when omitted" },
		session: { type: "string", description: "Resume a saved provisioning attempt using its assigned session" },
		pretty: prettyArg,
	},
	run: async ({ values }) => {
		await provisionAssignedAgent(values);
	},
});

export default createCommand;
