/**
 * Startup environment validation. Call from the server entrypoint so
 * misconfigured deployments fail fast instead of erroring on first use.
 */

import { parseChatSigningJwk } from "@server/infra/chat-signing-key";
import { decodeSecretEncryptionKey } from "@server/infra/secret-encryption";

const SERVER_REQUIRED_IN_PRODUCTION = [
	"DATABASE_URL",
	"REDIS_URL",
	"BETTER_AUTH_SECRET",
	"BETTER_AUTH_URL",
	"S2_BASIN",
	"S2_ACCESS_TOKEN",
	"CHAT_MESSAGE_SIGNING_PRIVATE_JWK",
	"SECRETS_ENCRYPTION_KEY",
	"AUTUMN_SECRET_KEY",
	"RESEND_API_KEY",
] as const;

const SERVER_RECOMMENDED = ["TURBOPUFFER_API_KEY", "OPENAI_API_KEY", "WEB_URL"] as const;

export function validateEnv(options: { requireAll?: boolean } = {}) {
	const requireAll = options.requireAll ?? process.env.NODE_ENV === "production";

	const missingRequired = SERVER_REQUIRED_IN_PRODUCTION.filter((name) => !process.env[name]);
	const missingRecommended = SERVER_RECOMMENDED.filter((name) => !process.env[name]);

	if (missingRecommended.length > 0) {
		console.warn(`[env] Missing optional configuration (degraded features): ${missingRecommended.join(", ")}`);
	}

	// Missing required variables are the more fundamental configuration error,
	// so they are reported before value-format problems like a malformed key.
	if (missingRequired.length > 0) {
		if (requireAll) {
			throw new Error(`[env] Missing required environment variables: ${missingRequired.join(", ")}`);
		}

		console.warn(`[env] Missing environment variables (required in production): ${missingRequired.join(", ")}`);
	}

	validateEncryptionKey(requireAll);

	validateChatSigningKey(requireAll);
}

function validateChatSigningKey(requireAll: boolean) {
	const raw = process.env.CHAT_MESSAGE_SIGNING_PRIVATE_JWK;

	if (!raw) return;

	try {
		parseChatSigningJwk(raw);
	} catch (error) {
		if (requireAll) throw error;
		console.warn(`[env] ${error instanceof Error ? error.message : String(error)}`);
	}
}

function validateEncryptionKey(requireAll: boolean) {
	if (process.env.SECRETS_ENCRYPTION_KEY) {
		try {
			decodeSecretEncryptionKey(process.env.SECRETS_ENCRYPTION_KEY);
		} catch (error) {
			if (requireAll) throw error;
			console.warn(
				`[env] Invalid SECRETS_ENCRYPTION_KEY: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
}
