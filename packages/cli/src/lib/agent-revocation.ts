import { signHostJWT } from "@auth/agent";
import type { FileAgentStorage } from "@/lib/agent-storage";
import { CliError, errorDocument } from "@/lib/json-output";
import { requestWithTimeout } from "@/lib/request";

export type RemoteRevocation = {
	attempted: boolean;
	status: "confirmed" | "failed" | "unavailable";
	error?: ReturnType<typeof errorDocument>["error"];
};

function revokeEndpoint(issuer: string, configured?: string): string {
	const endpoint = configured ?? "/agent/revoke";

	const raw = /^https?:\/\//i.test(endpoint)
		? endpoint
		: `${issuer.replace(/\/+$/, "")}/${endpoint.replace(/^\/+/, "")}`;

	let url: URL;

	try {
		url = new URL(raw);
	} catch {
		throw new CliError("Saved Agent Auth revoke endpoint is invalid.", "invalid_revoke_endpoint");
	}

	if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
		throw new CliError("Saved Agent Auth revoke endpoint is invalid.", "invalid_revoke_endpoint");
	}

	return url.toString();
}

/** Attempt a verifiable remote revoke without changing local credential state. */
export async function revokeRemote(
	storage: FileAgentStorage,
	agentId: string,
	assertCurrent?: () => void,
): Promise<RemoteRevocation> {
	const connection = await storage.getAgentConnection(agentId);
	const host = await storage.getHostIdentity();
	const provider = connection ? await storage.getProviderConfig(connection.issuer) : null;

	if (!connection || !host || !provider) {
		assertCurrent?.();

		return { attempted: false, status: "unavailable" };
	}

	let token: string;
	let endpoint: string;

	try {
		token = await signHostJWT({ hostKeypair: host.keypair, audience: provider.issuer });
		endpoint = revokeEndpoint(provider.issuer, provider.endpoints.revoke);
	} catch (error) {
		assertCurrent?.();

		return { attempted: false, status: "failed", error: errorDocument(error).error };
	}

	// Check after asynchronous credential reads and signing, immediately before the request.
	assertCurrent?.();

	try {
		const response = await requestWithTimeout(
			endpoint,
			{
				method: "POST",
				headers: {
					accept: "application/json",
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({ agent_id: agentId }),
				redirect: "manual",
				signal: AbortSignal.timeout(10_000),
			},
			connection.issuer,
		);

		if (response.ok) return { attempted: true, status: "confirmed" };

		const error = new CliError(
			`Remote revocation returned HTTP ${response.status}.`,
			`http_${response.status}`,
			response.status,
			undefined,
			response.headers.get("x-request-id") ?? undefined,
		);

		return { attempted: true, status: "failed", error: errorDocument(error).error };
	} catch (error) {
		return { attempted: true, status: "failed", error: errorDocument(error).error };
	}
}
