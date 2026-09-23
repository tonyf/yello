import { db } from "@server/db";
import { getWebUrl } from "@server/infra/portless";
import { decodeProtectedHeader, importJWK, jwtVerify, type JWK } from "jose";

/** A read-scoped agent JWT alone cannot authorize destructive harness retirement. */
export async function validArchiveHostProof(token: string | undefined, runtimeId: string, userId: string) {
	if (!token) return null;

	const runtime = await db.query.agentAuth.findFirst({ where: { id: { eq: runtimeId } } });

	const host = runtime?.hostId ? await db.query.agentHost.findFirst({ where: { id: { eq: runtime.hostId } } }) : null;

	if (
		!host?.publicKey ||
		host.userId !== userId ||
		host.status !== "active" ||
		(host.expiresAt !== null && host.expiresAt <= new Date())
	)
		return null;

	try {
		const header = decodeProtectedHeader(token);
		const alg = header.alg;

		if (header.typ !== "host+jwt" || (alg !== "EdDSA" && alg !== "ES256")) return null;
		// SAFETY: The registered host key is parsed as JSON; jose validates its JWK shape and algorithm.
		const key = await importJWK(JSON.parse(host.publicKey) as JWK, alg);
		const origin = process.env.BETTER_AUTH_URL || getWebUrl();
		const audience = `${origin.replace(/\/+$/, "")}/api/auth`;

		const { payload } = await jwtVerify(token, key, {
			audience,
			issuer: host.id,
			algorithms: [alg],
			maxTokenAge: "60s",
		});

		return payload.sub === host.id ? host.id : null;
	} catch {
		return null;
	}
}
