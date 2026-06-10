/**
 * At-rest encryption for stored secrets (webhook signing secrets).
 *
 * AES-256-GCM under SECRETS_ENCRYPTION_KEY (base64url-encoded 32 bytes).
 * Stored format: `enc:v1:<iv base64url>:<ciphertext+tag base64url>`.
 * Values without the prefix are treated as legacy plaintext, so rollout is
 * incremental: new writes encrypt, reads handle both, and the backfill script
 * (scripts/encrypt-webhook-secrets.ts) migrates old rows.
 *
 * When SECRETS_ENCRYPTION_KEY is unset, values pass through as plaintext
 * (dev/test); production should always set it.
 */

const ENCRYPTED_PREFIX = "enc:v1:";

let cachedKey: Promise<CryptoKey> | null | undefined;

function getEncryptionKey(): Promise<CryptoKey> | null {
	if (cachedKey === undefined) {
		const raw = process.env.SECRETS_ENCRYPTION_KEY;
		if (!raw) {
			console.warn("[secret-encryption] SECRETS_ENCRYPTION_KEY is not set; secrets are stored in plaintext");
			cachedKey = null;
		} else {
			const keyBytes = Buffer.from(raw, "base64url");
			if (keyBytes.length !== 32) {
				throw new Error("SECRETS_ENCRYPTION_KEY must be base64url-encoded 32 bytes");
			}
			cachedKey = crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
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
	if (!key) return plaintext;

	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ciphertext = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv },
		await key,
		new TextEncoder().encode(plaintext),
	);
	return `${ENCRYPTED_PREFIX}${Buffer.from(iv).toString("base64url")}:${Buffer.from(ciphertext).toString("base64url")}`;
}

export async function decryptSecret(stored: string): Promise<string> {
	if (!isEncryptedSecret(stored)) return stored;

	const key = getEncryptionKey();
	if (!key) {
		throw new Error("Encrypted secret found but SECRETS_ENCRYPTION_KEY is not set");
	}

	const [ivPart, ciphertextPart] = stored.slice(ENCRYPTED_PREFIX.length).split(":");
	if (!ivPart || !ciphertextPart) {
		throw new Error("Malformed encrypted secret");
	}

	const plaintext = await crypto.subtle.decrypt(
		{ name: "AES-GCM", iv: Buffer.from(ivPart, "base64url") },
		await key,
		Buffer.from(ciphertextPart, "base64url"),
	);
	return new TextDecoder().decode(plaintext);
}
