import { createHash, createHmac } from "node:crypto";
import { decodeSecretEncryptionKey } from "@server/infra/secret-encryption";
import { StreamError } from "./errors";

export function operationKey(clientKey: string) {
	return hash(`yello.operation.key.v1\n${clientKey}`);
}
export function legacyOperationKey(clientKey: string) {
	return `legacy:${hash(`yello.chat.idempotency-key.v1\n${clientKey}`)}`;
}
function hash(value: string) {
	return createHash("sha256").update(value).digest("base64url");
}
function keys() {
	const raw = process.env.SECRETS_ENCRYPTION_KEY;
	if (!raw) throw new Error("SECRETS_ENCRYPTION_KEY is required for conversation digests");
	const current = decodeSecretEncryptionKey(raw);
	const id = `hmac-v1:${createHash("sha256").update(current).digest("hex").slice(0, 16)}`;
	const all = new Map<string, Uint8Array>([[id, current]]);
	if (process.env.CONVERSATION_DIGEST_KEYS) {
		let retired: unknown;
		try {
			retired = JSON.parse(process.env.CONVERSATION_DIGEST_KEYS);
		} catch {
			throw new Error("Invalid conversation digest key configuration");
		}
		if (!retired || typeof retired !== "object" || Array.isArray(retired))
			throw new Error("Invalid conversation digest key configuration");
		for (const [kid, value] of Object.entries(retired)) {
			if (typeof value !== "string" || kid === id) throw new Error("Invalid retired conversation digest key");
			all.set(kid, decodeSecretEncryptionKey(value));
		}
	}
	return { id, all };
}
/** Property order is explicit at call sites; raw content never enters the stream. */
export function requestDigest(value: unknown, keyId?: string) {
	const ring = keys();
	const digestKeyId = keyId ?? ring.id;
	const key = ring.all.get(digestKeyId);
	if (!key)
		throw new StreamError(
			"stream_unavailable",
			"A retired request-digest key is required to verify this retry.",
			503,
		);
	return {
		digestKeyId,
		requestDigest: createHmac("sha256", key)
			.update(`yello.conversation.request.v1\n${JSON.stringify(value)}`)
			.digest("base64url"),
	};
}
export function matchesRequest(
	stored: { requestDigest: string; digestKeyId: string },
	request: unknown,
	legacyContent?: string,
) {
	return (
		stored.requestDigest ===
		(stored.digestKeyId === "legacy-sha256"
			? legacyContent === undefined
				? ""
				: hash(legacyContent)
			: requestDigest(request, stored.digestKeyId).requestDigest)
	);
}
