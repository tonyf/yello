import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

function getEncryptionKey(): Buffer {
	const key = process.env.SECRETS_ENCRYPTION_KEY;
	if (!key) {
		throw new Error("SECRETS_ENCRYPTION_KEY environment variable is not set");
	}

	const buf = Buffer.from(key, "base64");
	if (buf.length !== 32) {
		throw new Error(
			"SECRETS_ENCRYPTION_KEY must be exactly 32 bytes (256 bits) encoded as base64. " +
				`Got ${buf.length} bytes. Generate one with: openssl rand -base64 32`,
		);
	}
	return buf;
}

/**
 * Encrypts a plaintext string using AES-256-GCM.
 * Returns a base64 string containing: IV (12 bytes) + ciphertext + auth tag (16 bytes).
 */
export function encrypt(plaintext: string): string {
	const key = getEncryptionKey();
	const iv = randomBytes(IV_LENGTH);
	const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });

	const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
	const authTag = cipher.getAuthTag();

	return Buffer.concat([iv, encrypted, authTag]).toString("base64");
}

/**
 * Decrypts a base64 string that was produced by `encrypt()`.
 * Returns the original plaintext.
 */
export function decrypt(encoded: string): string {
	const key = getEncryptionKey();
	const data = Buffer.from(encoded, "base64");

	const iv = data.subarray(0, IV_LENGTH);
	const authTag = data.subarray(data.length - AUTH_TAG_LENGTH);
	const ciphertext = data.subarray(IV_LENGTH, data.length - AUTH_TAG_LENGTH);

	const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
	decipher.setAuthTag(authTag);

	return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
