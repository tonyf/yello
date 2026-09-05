import type { HostIdentity } from "@auth/agent";
import { createHumanAuthClient, humanAuthError } from "@/lib/human-auth";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { CliError } from "@/lib/json-output";
import { requestWithTimeout } from "@/lib/request";

type PrepareAgentHostOptions = {
	serverUrl: string;
	host: HostIdentity;
	name: string;
	capabilities: readonly string[];
};

async function throwResponse(response: Response, fallback: string): Promise<never> {
	const text = await response.text();
	let details: unknown;
	try {
		details = text ? JSON.parse(text) : undefined;
	} catch {
		details = text || undefined;
	}
	const body = details && typeof details === "object" ? (details as Record<string, unknown>) : undefined;
	throw new CliError(
		(typeof body?.message === "string" && body.message) || fallback,
		(typeof body?.error === "string" && body.error) || `http_${response.status}`,
		response.status,
		details,
	);
}

function humanHeaders(storage: FileHumanCredentialStorage, serverUrl: string): HeadersInit {
	const credential = storage.get(serverUrl);
	if (!credential) throw new CliError("The saved human session is unavailable.", "missing_human_session");
	return {
		authorization: `${credential.tokenType} ${credential.accessToken}`,
		"content-type": "application/json",
	};
}

export async function getHumanSession(serverUrl: string) {
	const storage = new FileHumanCredentialStorage();
	if (!storage.get(serverUrl)) return null;

	const auth = createHumanAuthClient(storage, serverUrl);
	let session: Awaited<ReturnType<typeof auth.getSession>>;
	try {
		session = await auth.getSession();
	} catch (error) {
		throw humanAuthError(error, "Unable to validate the saved human session.");
	}
	if (session.error) throw humanAuthError(session.error, "Unable to validate the saved human session.");
	if (!session.data) {
		storage.delete(serverUrl);
		return null;
	}

	return session.data;
}

export async function prepareAgentHost(options: PrepareAgentHostOptions): Promise<boolean> {
	if (!(await getHumanSession(options.serverUrl))) return false;
	const storage = new FileHumanCredentialStorage();

	const response = await requestWithTimeout(`${options.serverUrl}/api/auth/host/create`, {
		method: "POST",
		headers: humanHeaders(storage, options.serverUrl),
		body: JSON.stringify({
			name: options.name,
			public_key: options.host.keypair.publicKey,
			default_capabilities: options.capabilities,
		}),
	});
	if (!response.ok) await throwResponse(response, "Unable to authorize this CLI host.");
	return true;
}

export async function bootstrapPrivateAgent(serverUrl: string, agentId: string, username: string): Promise<void> {
	const storage = new FileHumanCredentialStorage();
	const response = await requestWithTimeout(`${serverUrl}/api/agents/ephemeral/bootstrap`, {
		method: "POST",
		headers: humanHeaders(storage, serverUrl),
		body: JSON.stringify({ agentId, username }),
	});
	if (!response.ok) await throwResponse(response, "Unable to create the private agent profile.");
}
