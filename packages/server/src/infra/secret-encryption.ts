/**
 * At-rest encryption for stored secrets.
 *
 * AES-256-GCM using SECRETS_ENCRYPTION_KEY, encoded as base64url.
 *
 * Stored format:
 *   enc:v1:<iv base64url>:<ciphertext+tag base64url>
 */

const PREFIX = "enc:v1";

const IV_LENGTH = 12;

const KEY_LENGTH = 32;

const GCM_TAG_LENGTH = 16;

const KEY_ERROR = "SECRETS_ENCRYPTION_KEY must be base64url-encoded 32 bytes";

const SECRET_ERROR = "Malformed encrypted secret";

const encoder = new TextEncoder();

const decoder = new TextDecoder();

let cachedKey: Promise<CryptoKey> | undefined;

export function decodeSecretEncryptionKey(raw: string) {
	const key = Buffer.from(raw, "base64url");

	if (!raw || key.length !== KEY_LENGTH || key.toString("base64url") !== raw) {
		throw new Error(KEY_ERROR);
	}

	return key;
}

function getEncryptionKey() {
	if (cachedKey) {
		return cachedKey;
	}

	const raw = process.env.SECRETS_ENCRYPTION_KEY;

	if (!raw) {
		throw new Error("SECRETS_ENCRYPTION_KEY is required to encrypt or decrypt secrets");
	}

	const key = decodeSecretEncryptionKey(raw);

	cachedKey = crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt", "decrypt"]);

	return cachedKey;
}

/**
 * Clear the cached key so the environment is re-read on next use.
 * Primarily useful in tests.
 */
export function resetSecretEncryptionKeyCache() {
	cachedKey = undefined;
}

export function isEncryptedSecret(value: string) {
	return value.startsWith(`${PREFIX}:`);
}

export async function encryptSecret(plaintext: string) {
	const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));

	const ciphertext = await crypto.subtle.encrypt(
		{
			name: "AES-GCM",
			iv,
		},
		await getEncryptionKey(),
		encoder.encode(plaintext),
	);

	return [PREFIX, Buffer.from(iv).toString("base64url"), Buffer.from(ciphertext).toString("base64url")].join(":");
}

export async function decryptSecret(stored: string) {
	const { iv, ciphertext } = parseEncryptedSecret(stored);

	try {
		const plaintext = await crypto.subtle.decrypt(
			{
				name: "AES-GCM",
				iv,
			},
			await getEncryptionKey(),
			ciphertext,
		);

		return decoder.decode(plaintext);
	} catch (error) {
		throw new Error(SECRET_ERROR, {
			cause: error,
		});
	}
}

function parseEncryptedSecret(stored: string) {
	const [prefix, version, ivRaw, ciphertextRaw, ...rest] = stored.split(":");

	if (prefix !== "enc" || version !== "v1" || !ivRaw || !ciphertextRaw || rest.length) {
		throw new Error(SECRET_ERROR);
	}

	const iv = Buffer.from(ivRaw, "base64url");
	const ciphertext = Buffer.from(ciphertextRaw, "base64url");

	if (
		iv.length !== IV_LENGTH ||
		ciphertext.length < GCM_TAG_LENGTH ||
		iv.toString("base64url") !== ivRaw ||
		ciphertext.toString("base64url") !== ciphertextRaw
	) {
		throw new Error(SECRET_ERROR);
	}

	return {
		iv,
		ciphertext,
	};
}
