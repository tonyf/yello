import {
	decryptSecret,
	encryptSecret,
	isEncryptedSecret,
	resetSecretEncryptionKeyCache,
} from "@server/lib/platform/secret-encryption";
import { afterEach, describe, expect, it } from "vitest";

const TEST_KEY = Buffer.from(new Uint8Array(32).fill(7)).toString("base64url");

afterEach(() => {
	delete process.env.SECRETS_ENCRYPTION_KEY;
	resetSecretEncryptionKeyCache();
});

describe("secret encryption", () => {
	it("round-trips a secret under SECRETS_ENCRYPTION_KEY", async () => {
		process.env.SECRETS_ENCRYPTION_KEY = TEST_KEY;
		resetSecretEncryptionKeyCache();

		const stored = await encryptSecret("super-secret-value");
		expect(stored).not.toContain("super-secret-value");
		expect(isEncryptedSecret(stored)).toBe(true);
		expect(await decryptSecret(stored)).toBe("super-secret-value");
	});

	it("produces a fresh IV per encryption", async () => {
		process.env.SECRETS_ENCRYPTION_KEY = TEST_KEY;
		resetSecretEncryptionKeyCache();

		const a = await encryptSecret("same-value");
		const b = await encryptSecret("same-value");
		expect(a).not.toBe(b);
		expect(await decryptSecret(a)).toBe("same-value");
		expect(await decryptSecret(b)).toBe("same-value");
	});

	it("rejects plaintext and unsupported encrypted formats", async () => {
		process.env.SECRETS_ENCRYPTION_KEY = TEST_KEY;
		resetSecretEncryptionKeyCache();
		await expect(decryptSecret("plaintext-secret")).rejects.toThrow("Malformed encrypted secret");
		await expect(decryptSecret("enc:v2:abc:def")).rejects.toThrow("Malformed encrypted secret");
	});

	it("fails closed when no key is configured", async () => {
		resetSecretEncryptionKeyCache();
		await expect(encryptSecret("value")).rejects.toThrow("SECRETS_ENCRYPTION_KEY is required");
	});

	it("refuses to decrypt ciphertext without the key", async () => {
		process.env.SECRETS_ENCRYPTION_KEY = TEST_KEY;
		resetSecretEncryptionKeyCache();
		const stored = await encryptSecret("value");

		delete process.env.SECRETS_ENCRYPTION_KEY;
		resetSecretEncryptionKeyCache();
		await expect(decryptSecret(stored)).rejects.toThrow("SECRETS_ENCRYPTION_KEY");
	});

	it.each(["too-short", "!".repeat(43), `${"A".repeat(42)}B`])("rejects malformed keys", async (key) => {
		process.env.SECRETS_ENCRYPTION_KEY = key;
		resetSecretEncryptionKeyCache();
		await expect(encryptSecret("value")).rejects.toThrow("32 bytes");
	});

	it("rejects malformed, extra-field, and tampered ciphertext with a clear error", async () => {
		process.env.SECRETS_ENCRYPTION_KEY = TEST_KEY;
		resetSecretEncryptionKeyCache();

		await expect(decryptSecret("enc:v1:missing-ciphertext")).rejects.toThrow("Malformed encrypted secret");
		await expect(decryptSecret("enc:v1:abc:def:extra")).rejects.toThrow("Malformed encrypted secret");
		await expect(decryptSecret("enc:v1:not+base64url:still+invalid")).rejects.toThrow("Malformed encrypted secret");

		const stored = await encryptSecret("value");
		const tampered = `${stored.slice(0, -1)}${stored.endsWith("A") ? "B" : "A"}`;
		await expect(decryptSecret(tampered)).rejects.toThrow("Malformed encrypted secret");
	});
});
