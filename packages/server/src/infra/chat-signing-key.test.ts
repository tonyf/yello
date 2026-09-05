import { generateKeyPairSync, webcrypto } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseChatSigningJwk } from "./chat-signing-key";
import { validateEnv } from "./env";

const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const jwk = { ...pair.privateKey.export({ format: "jwk" }), kid: "test-chat-signing" };

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("chat signing configuration", () => {
	it("accepts a private key that can sign verifiable messages", async () => {
		const parsed = parseChatSigningJwk(JSON.stringify(jwk));
		const algorithm = { name: "ECDSA", namedCurve: "P-256" };
		const privateKey = await webcrypto.subtle.importKey("jwk", parsed, algorithm, false, ["sign"]);
		const publicKey = await webcrypto.subtle.importKey(
			"jwk",
			pair.publicKey.export({ format: "jwk" }),
			algorithm,
			false,
			["verify"],
		);
		const message = new TextEncoder().encode("chat signing regression");
		const signingAlgorithm = { name: "ECDSA", hash: "SHA-256" };
		const signature = await webcrypto.subtle.sign(signingAlgorithm, privateKey, message);
		expect(await webcrypto.subtle.verify(signingAlgorithm, publicKey, signature, message)).toBe(true);
		expect(parsed.kid).toBe("test-chat-signing");
	});

	it("rejects the malformed production format without exposing the key", () => {
		const malformed = `'${JSON.stringify(jwk).slice(0, -1)}`;
		expect(() => parseChatSigningJwk(malformed)).toThrow("must be valid JSON");
		try {
			parseChatSigningJwk(malformed);
		} catch (error) {
			expect(String(error)).not.toContain(jwk.d);
		}
	});

	it.each([
		null,
		[],
		{},
		{ ...jwk, d: undefined },
		{ ...jwk, crv: "P-384" },
		{ ...jwk, x: "invalid" },
	])("rejects invalid private key configuration %#", (value) =>
		expect(() => parseChatSigningJwk(JSON.stringify(value))).toThrow("P-256 private JWK"));

	it("rejects invalid curve points", () => {
		const zero = Buffer.alloc(32).toString("base64url");
		expect(() => parseChatSigningJwk(JSON.stringify({ ...jwk, x: zero, y: zero }))).toThrow(
			"invalid P-256 key material",
		);
	});

	it("fails production validation before accepting traffic", () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		for (const name of [
			"DATABASE_URL",
			"REDIS_URL",
			"BETTER_AUTH_SECRET",
			"BETTER_AUTH_URL",
			"S2_BASIN",
			"S2_ACCESS_TOKEN",
			"AUTUMN_SECRET_KEY",
			"RESEND_API_KEY",
		]) {
			vi.stubEnv(name, "configured");
		}
		vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64url"));
		vi.stubEnv("CHAT_MESSAGE_SIGNING_PRIVATE_JWK", "'malformed-private-key");
		expect(() => validateEnv({ requireAll: true })).toThrow("must be valid JSON");
		vi.stubEnv("CHAT_MESSAGE_SIGNING_PRIVATE_JWK", JSON.stringify(jwk));
		expect(() => validateEnv({ requireAll: true })).not.toThrow();
	});
});
