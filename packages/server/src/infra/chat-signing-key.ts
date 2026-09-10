import { createPrivateKey } from "node:crypto";
import { z } from "zod";

export type ChatSigningJwk = JsonWebKey & { kid?: string };

/** Validate configuration without including private key material in errors. */
export function parseChatSigningJwk(raw: string): ChatSigningJwk {
	let input: unknown;

	try {
		input = JSON.parse(raw);
	} catch {
		throw new Error("CHAT_MESSAGE_SIGNING_PRIVATE_JWK must be valid JSON");
	}

	const parsed = signingJwkSchema.safeParse(input);

	if (!parsed.success) {
		throw new Error("CHAT_MESSAGE_SIGNING_PRIVATE_JWK must be a P-256 private JWK");
	}

	const jwk = parsed.data;

	try {
		createPrivateKey({ key: jwk, format: "jwk" });
	} catch {
		throw new Error("CHAT_MESSAGE_SIGNING_PRIVATE_JWK contains invalid P-256 key material");
	}

	return jwk;
}

function isCoordinate(value: string): boolean {
	const bytes = Buffer.from(value, "base64url");

	return bytes.length === 32 && bytes.toString("base64url") === value;
}

const signingJwkSchema = z.looseObject({
	kty: z.literal("EC"),
	crv: z.literal("P-256"),
	d: z.string().refine(isCoordinate),
	x: z.string().refine(isCoordinate),
	y: z.string().refine(isCoordinate),
	kid: z
		.string()
		.refine((value) => value.trim().length > 0)
		.optional(),
});
