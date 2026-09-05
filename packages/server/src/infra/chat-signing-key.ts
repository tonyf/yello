import { createPrivateKey } from "node:crypto";

export type ChatSigningJwk = JsonWebKey & { kid?: string };

/** Validate configuration without including private key material in errors. */
export function parseChatSigningJwk(raw: string): ChatSigningJwk {
	let jwk: ChatSigningJwk;
	try {
		jwk = JSON.parse(raw);
	} catch {
		throw new Error("CHAT_MESSAGE_SIGNING_PRIVATE_JWK must be valid JSON");
	}

	if (
		!jwk ||
		typeof jwk !== "object" ||
		jwk.kty !== "EC" ||
		jwk.crv !== "P-256" ||
		![jwk.d, jwk.x, jwk.y].every(isCoordinate) ||
		(jwk.kid !== undefined && (typeof jwk.kid !== "string" || !jwk.kid.trim()))
	) {
		throw new Error("CHAT_MESSAGE_SIGNING_PRIVATE_JWK must be a P-256 private JWK");
	}

	try {
		createPrivateKey({ key: jwk, format: "jwk" });
	} catch {
		throw new Error("CHAT_MESSAGE_SIGNING_PRIVATE_JWK contains invalid P-256 key material");
	}
	return jwk;
}

function isCoordinate(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const bytes = Buffer.from(value, "base64url");
	return bytes.length === 32 && bytes.toString("base64url") === value;
}
