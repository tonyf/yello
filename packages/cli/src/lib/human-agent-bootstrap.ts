import type { HostIdentity } from "@auth/agent";
import { z } from "zod";
import { acquireLoginLease } from "@/lib/agent-storage";
import { cliCommand } from "@/lib/current-cli";
import type { AgentSharing } from "@/lib/directory-sharing";
import { createHumanAuthClient, humanAuthError } from "@/lib/human-auth";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { CliError } from "@/lib/json-output";
import { assertRequestActive, requestDelay, requestWithTimeout } from "@/lib/request";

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

	const body = z
		.object({ message: z.string().optional().catch(undefined), error: z.string().optional().catch(undefined) })
		.safeParse(details).data;

	// Routes send either a machine code or a sentence in `error`, as the agent API client also handles.
	const machineCode = body?.error && /^[a-z][a-z0-9_]*$/.test(body.error) ? body.error : undefined;

	throw new CliError(
		body?.message || (machineCode ? undefined : body?.error) || fallback,
		machineCode || `http_${response.status}`,
		response.status,
		details,
	);
}

function humanHeaders(storage: FileHumanCredentialStorage, serverUrl: string): HeadersInit {
	const credential = storage.get(serverUrl);

	if (!credential)
		throw new CliError(
			`Human authorization is required for this operation. Run ${cliCommand(["login"])}, then retry. Keep the current agent identity; agent authorization and delivery readiness are separate.`,
			"missing_human_session",
		);

	return {
		authorization: `${credential.tokenType} ${credential.accessToken}`,
		"content-type": "application/json",
	};
}

export async function humanRequest(
	serverUrl: string,
	path: string,
	method = "GET",
	body?: z.infer<ReturnType<typeof z.json>>,
): Promise<Response> {
	const init: RequestInit = {
		method,
		headers: humanHeaders(new FileHumanCredentialStorage(), serverUrl),
		redirect: "manual",
	};

	if (body !== undefined) init.body = JSON.stringify(body);
	const response = await requestWithTimeout(`${serverUrl}${path}`, init);

	// The saved token expired or was revoked; recovery is the same as having no session.
	if (response.status === 401)
		throw new CliError(
			"The saved human session is no longer valid. Run `yello login`, then retry.",
			"missing_human_session",
			401,
		);

	// Buffer the body, success or error, while the request deadline still applies, so a server
	// that stalls mid-body surfaces as request_timeout instead of a raw abort in a later read.
	let buffered: ArrayBuffer;

	try {
		buffered = await response.arrayBuffer();
	} catch (error) {
		if (error instanceof DOMException && error.name === "TimeoutError")
			throw new CliError("The request timed out before the server responded.", "request_timeout");
		throw error;
	}

	const settled = new Response(buffered.byteLength ? buffered : null, response);

	if (!settled.ok) await throwResponse(settled, `${method} ${path} failed with HTTP ${settled.status}.`);

	return settled;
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
		return null;
	}

	return session.data;
}

export async function acquireBootstrapLease(serverUrl: string): Promise<() => void> {
	const deadline = Date.now() + 30_000;

	for (;;) {
		assertRequestActive();

		try {
			return acquireLoginLease("host-bootstrap", serverUrl);
		} catch (error) {
			if (!(error instanceof CliError) || error.code !== "login_in_progress" || Date.now() >= deadline) throw error;
			await requestDelay(50);
		}
	}
}

/** Hold host defaults from preparation through registration and profile bootstrap. */
export async function prepareAgentHost(options: PrepareAgentHostOptions): Promise<(() => void) | null> {
	if (!(await getHumanSession(options.serverUrl))) return null;
	const release = await acquireBootstrapLease(options.serverUrl);

	try {
		await authorizeHost(options);

		return release;
	} catch (error) {
		release();
		throw error;
	}
}

async function authorizeHost(options: PrepareAgentHostOptions): Promise<void> {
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
}

export async function bootstrapEphemeralAgent(
	serverUrl: string,
	agentId: string,
	username: string,
	sharing?: AgentSharing,
): Promise<void> {
	const storage = new FileHumanCredentialStorage();

	const response = await requestWithTimeout(`${serverUrl}/api/agents/ephemeral/bootstrap`, {
		method: "POST",
		headers: humanHeaders(storage, serverUrl),
		body: JSON.stringify({ agentId, username, ...sharing }),
	});

	if (!response.ok) await throwResponse(response, "Unable to create the agent profile.");
}

/** Checked before registering a runtime, so a wrong organization leaves no runtime to clean up. */
export async function assertOrganizationMember(serverUrl: string, organizationId: string): Promise<void> {
	const response = await humanRequest(serverUrl, "/api/auth/organization/list");
	const organizations = z.array(z.object({ id: z.string() })).safeParse(await response.json());

	if (!organizations.success)
		throw new CliError("The server returned an invalid organization list.", "invalid_response");

	if (!organizations.data.some(({ id }) => id === organizationId))
		throw new CliError("Choose an organization you belong to.", "organization_not_found");
}
