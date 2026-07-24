import { AgentHandleError } from "@server/features/agents/agent-handles";

export function agentHandleErrorResponse(c: { json: (body: unknown, status?: number) => Response }, error: unknown) {
	if (error instanceof AgentHandleError) {
		return c.json({ error: error.message }, error.status);
	}
	return null;
}
