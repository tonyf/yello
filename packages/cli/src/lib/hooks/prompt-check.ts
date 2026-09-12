import { FileAgentStorage } from "@/lib/agent-storage";
import { CliError } from "@/lib/json-output";
import type { SessionContext } from "@/lib/session-context";
import { armInstruction } from "./output";
import { readRegistration, registrationRequest } from "./registration";

/**
 * A suppressed Monitor sends no close event, so each prompt checks the connector for a live stream.
 * Anything short of a bound Claude connector with a stream is silence: session-start owns setup errors.
 */
export async function promptCheck(context: SessionContext, serverUrl: string): Promise<string | undefined> {
	if (context.harness !== "claude") return undefined;
	const record = new FileAgentStorage().getNativeAttachment(context.key);

	if (!record || record.serverUrl !== serverUrl) return undefined;

	try {
		const registration = readRegistration(record.connection.registration);

		if (registration.via !== "claude" || registration.generation !== record.connection.generation) return undefined;
		const status = await registrationRequest(registration, "status", context.key);

		if (status.contextKey !== context.key || !status.stream || status.stream.active) return undefined;
	} catch (error) {
		if (error instanceof CliError && error.code === "invalid_hook_input") throw error;

		return undefined;
	}

	return `Yello stream: disconnected. ${armInstruction(record.identity.handle, serverUrl)}`;
}
