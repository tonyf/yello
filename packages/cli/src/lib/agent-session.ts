let invocationSession: string | undefined;

export function setInvocationAgentSession(session: string | undefined): void {
	invocationSession = session;
}

export function invocationAgentSession(): string | undefined {
	return invocationSession;
}
