import { AgentAuthSDKError } from "@auth/agent";
import type { AgentSelf, YelloApi } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import { assertRequestActive, requestDelay } from "@/lib/request";

const AGENT_READINESS_TIMEOUT_MS = 20_000;

export async function waitForReadiness<T>(
	operation: () => Promise<T>,
	shouldRetry: (cause: unknown) => boolean,
	timeoutMs = AGENT_READINESS_TIMEOUT_MS,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	let attempt = 0;

	for (;;) {
		assertRequestActive();

		try {
			return await operation();
		} catch (error) {
			const remaining = deadline - Date.now();

			if (!shouldRetry(error) || remaining <= 0) throw error;
			await requestDelay(Math.min(remaining, 1000, 100 + attempt * 100));
			attempt += 1;
		}
	}
}

export function isAgentAuthenticationRace(cause: unknown): boolean {
	return (
		(cause instanceof AgentAuthSDKError && (cause.status === 401 || cause.code === "not_authenticated")) ||
		(cause instanceof CliError &&
			cause.status === 401 &&
			(cause.code === "not_authenticated" || cause.code === "http_401"))
	);
}

export async function waitForProfile(api: YelloApi, includeUnboundProfile: boolean): Promise<AgentSelf> {
	return waitForReadiness(
		() => api.self(),
		(error) =>
			isAgentAuthenticationRace(error) ||
			(includeUnboundProfile &&
				error instanceof CliError &&
				(error.status === 401 || error.status === 403 || error.status === 404)),
	);
}
