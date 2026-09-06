import { db } from "@server/db";
import type { AgentAuthType } from "@server/features/auth";
import { HTTPException } from "hono/http-exception";

/** Only call after setupAuth has verified and consumed this request's JWT. */
export async function createEventAuthorization(session: AgentAuthType["agentSession"], authorization?: string) {
	let expiresAt: number;
	try {
		const token = authorization?.replace(/^Bearer\s+/i, "");
		const payload = JSON.parse(Buffer.from(token?.split(".")[1] ?? "", "base64url").toString());
		if (!Number.isFinite(payload.iat) || !Number.isFinite(payload.exp)) throw new Error();
		// Match agent-auth's configured/default 60-second JWT max age. Parsing
		// here only bounds an already verified request; it never authenticates.
		expiresAt = Math.min(payload.exp, payload.iat + 60) * 1000;
	} catch {
		throw new HTTPException(401);
	}
	const original = await db.query.agentAuth.findFirst({ where: { id: { eq: session.agent.id } } });
	if (!original) throw new HTTPException(401);
	return async (): Promise<AgentAuthType["agentSession"]> => {
		if (Date.now() >= expiresAt) throw new HTTPException(401);
		const current = await db.query.agentAuth.findFirst({
			where: { id: { eq: session.agent.id } },
			with: { agentHost: true, agentCapabilityGrants: true },
		});
		const now = Date.now();
		if (
			!current ||
			current.status !== "active" ||
			current.publicKey !== original.publicKey ||
			current.userId !== original.userId ||
			current.hostId !== original.hostId ||
			(current.expiresAt && current.expiresAt.getTime() <= now) ||
			!current.agentHost ||
			current.agentHost.status !== "active" ||
			(current.agentHost.expiresAt && current.agentHost.expiresAt.getTime() <= now)
		)
			throw new HTTPException(401);
		return {
			...session,
			agent: {
				...session.agent,
				capabilityGrants: session.agent.capabilityGrants.filter((grant) =>
					current.agentCapabilityGrants.some(
						(currentGrant) =>
							currentGrant.capability === grant.capability &&
							currentGrant.status === "active" &&
							(!currentGrant.expiresAt || currentGrant.expiresAt.getTime() > now),
					),
				),
			},
		};
	};
}
