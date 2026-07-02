import { AgentHandleError, resolveAgentIdentifier } from "@/lib/agent-handles";

export function agentHandleErrorResponse(c: { json: (body: unknown, status?: number) => Response }, error: unknown) {
	if (error instanceof AgentHandleError) {
		return c.json({ error: error.message }, error.status);
	}
	return null;
}

/**
 * Resolves an agent by userId/handle, returning the userId on success
 * or an error response payload on failure.
 */
export async function resolveAgentIdOrError(input: {
	userId?: string;
	handle?: string;
	userIdField: string;
	handleField: string;
}): Promise<{ ok: true; userId: string } | { ok: false; error: string; status: 400 | 404 }> {
	try {
		const result = await resolveAgentIdentifier(input);
		return { ok: true, userId: result.userId };
	} catch (error) {
		if (error instanceof AgentHandleError) {
			return { ok: false, error: error.message, status: error.status };
		}
		throw error;
	}
}
