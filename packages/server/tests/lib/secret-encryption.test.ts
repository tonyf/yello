import { afterEach, describe, expect, it } from "vitest";
import {
	decryptSecret,
	encryptSecret,
	isEncryptedSecret,
	resetSecretEncryptionKeyCache,
} from "@/lib/secret-encryption";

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

	it("passes unencrypted development values through decrypt unchanged", async () => {
		process.env.SECRETS_ENCRYPTION_KEY = TEST_KEY;
		resetSecretEncryptionKeyCache();
		expect(await decryptSecret("legacy-plaintext-secret")).toBe("legacy-plaintext-secret");
	});

	it("stores plaintext when no key is configured", async () => {
		resetSecretEncryptionKeyCache();
		expect(await encryptSecret("value")).toBe("value");
	});

	it("refuses to decrypt ciphertext without the key", async () => {
		process.env.SECRETS_ENCRYPTION_KEY = TEST_KEY;
		resetSecretEncryptionKeyCache();
		const stored = await encryptSecret("value");

		delete process.env.SECRETS_ENCRYPTION_KEY;
		resetSecretEncryptionKeyCache();
		await expect(decryptSecret(stored)).rejects.toThrow("SECRETS_ENCRYPTION_KEY");
	});

	it("rejects malformed keys", async () => {
		process.env.SECRETS_ENCRYPTION_KEY = "too-short";
		resetSecretEncryptionKeyCache();
		await expect(encryptSecret("value")).rejects.toThrow("32 bytes");
	});
});
