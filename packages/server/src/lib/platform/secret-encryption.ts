/**
 * At-rest encryption for stored secrets (webhook signing secrets).
 *
 * AES-256-GCM under SECRETS_ENCRYPTION_KEY (base64url-encoded 32 bytes).
 * Stored format: `enc:v1:<iv base64url>:<ciphertext+tag base64url>`.
 * Encryption and decryption fail closed when SECRETS_ENCRYPTION_KEY is unset.
 */

const ENCRYPTED_PREFIX = "enc:v1:";

let cachedKey: Promise<CryptoKey> | undefined;

export function decodeSecretEncryptionKey(raw: string): Buffer {
	if (!/^[A-Za-z0-9_-]+$/.test(raw)) {
		throw new Error("SECRETS_ENCRYPTION_KEY must be base64url-encoded 32 bytes");
	}
	const keyBytes = Buffer.from(raw, "base64url");
	if (keyBytes.length !== 32 || keyBytes.toString("base64url") !== raw) {
		throw new Error("SECRETS_ENCRYPTION_KEY must be base64url-encoded 32 bytes");
	}
	return keyBytes;
}

function getEncryptionKey(): Promise<CryptoKey> {
	if (cachedKey === undefined) {
		const raw = process.env.SECRETS_ENCRYPTION_KEY;
		if (!raw) {
			throw new Error("SECRETS_ENCRYPTION_KEY is required to encrypt or decrypt secrets");
		} else {
			const keyBytes = decodeSecretEncryptionKey(raw);
			cachedKey = crypto.subtle.importKey("raw", keyBytes as unknown as ArrayBuffer, { name: "AES-GCM" }, false, [
				"encrypt",
				"decrypt",
			]);
		}
	}
	return cachedKey;
}

/** Test hook: re-read SECRETS_ENCRYPTION_KEY on next use. */
export function resetSecretEncryptionKeyCache() {
	cachedKey = undefined;
}

export function isEncryptedSecret(value: string) {
	return value.startsWith(ENCRYPTED_PREFIX);
}

export async function encryptSecret(plaintext: string): Promise<string> {
	const key = getEncryptionKey();

	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ciphertext = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv },
		await key,
		new TextEncoder().encode(plaintext),
	);
	return `${ENCRYPTED_PREFIX}${Buffer.from(iv).toString("base64url")}:${Buffer.from(ciphertext).toString("base64url")}`;
}

export async function decryptSecret(stored: string): Promise<string> {
	const parts = stored.split(":");
	if (parts.length !== 4 || parts[0] !== "enc" || parts[1] !== "v1") {
		throw new Error("Malformed encrypted secret");
	}
	const [, , ivPart, ciphertextPart] = parts;
	const base64urlPattern = /^[A-Za-z0-9_-]+$/;
	if (!ivPart || !ciphertextPart || !base64urlPattern.test(ivPart) || !base64urlPattern.test(ciphertextPart)) {
		throw new Error("Malformed encrypted secret");
	}
	const iv = Buffer.from(ivPart, "base64url");
	const ciphertext = Buffer.from(ciphertextPart, "base64url");
	if (iv.length !== 12 || ciphertext.length < 16) {
		throw new Error("Malformed encrypted secret");
	}

	try {
		const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await getEncryptionKey(), ciphertext);
		return new TextDecoder().decode(plaintext);
	} catch (error) {
		if (error instanceof Error && error.message.includes("SECRETS_ENCRYPTION_KEY")) throw error;
		throw new Error("Malformed encrypted secret", { cause: error });
	}
}
