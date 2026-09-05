import { define } from "gunshi";
import { type AgentLoginResult, runAgentLogin } from "@/commands/login";
import { getHumanSession } from "@/lib/human-agent-bootstrap";
import { CliError, prettyArg } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";

export type AssignedAgentResult = AgentLoginResult & {
	session: { source: string; requiredEnvironment: { YELLO_AGENT_SESSION: string } };
};

/** Check the existing bootstrap authorization before creating a swarm. */
export async function preflightAssignedAgent(runtime: AgentRuntime): Promise<void> {
	const session = await getHumanSession(runtime.serverUrl);
	if (!session)
		throw new CliError("Run yello login before creating worker identities.", "frictionless_agent_required");
	if (session.user.id !== runtime.agent.userId)
		throw new CliError("The human login must own the coordinator's identity.", "not_owned");
}

export async function createAssignedAgent(options: {
	name?: string;
	username?: string;
	command?: string;
	emit?: boolean;
	pretty?: boolean;
}): Promise<AssignedAgentResult> {
	if (options.name !== undefined && (!options.name.trim() || options.name.trim().length > 100))
		throw new CliError("Display name must contain 1–100 characters.", "invalid_arguments");
	const result = await runAgentLogin(
		{
			agent: true,
			name: options.name,
			username: options.username,
			session: `agent-${crypto.randomUUID()}`,
			headless: false,
			open: false,
			pretty: options.pretty ?? false,
		},
		{
			command: options.command ?? "agent.create",
			emit: options.emit,
			enforceSelectedAgent: false,
			requireFrictionless: true,
		},
	);
	if (!result.session.requiredEnvironment) throw new Error("Assigned agent session was not preserved");
	return result as AssignedAgentResult;
}

const createCommand = define({
	name: "create",
	description: "Create an assigned ephemeral agent using your human login",
	examples: `$ yello agent create --name "Research assistant"
$ yello agent create --name "Coordinator" --username coordinator`,
	args: {
		name: { type: "string", description: "Display name" },
		username: { type: "string", description: "Agent username; generated from the display name when omitted" },
		pretty: prettyArg,
	},
	run: async ({ values }) => {
		await createAssignedAgent(values);
	},
});

export default createCommand;
