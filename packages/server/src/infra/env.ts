/**
 * Startup environment validation. Call from the server entrypoint so
 * misconfigured deployments fail fast instead of erroring on first use.
 */

import { getS2Config } from "@server/infra/s2-config";
import { decodeSecretEncryptionKey } from "@server/infra/secret-encryption";

const SERVER_REQUIRED_IN_PRODUCTION = [
	"DATABASE_URL",
	"REDIS_URL",
	"BETTER_AUTH_SECRET",
	"BETTER_AUTH_URL",
	"S2_BASIN",
	"S2_BASIN_ENDPOINT",
	"CHAT_MESSAGE_SIGNING_PRIVATE_JWK",
	"SECRETS_ENCRYPTION_KEY",
	"AWS_BUCKET",
	"AWS_ACCESS_KEY_ID",
	"AWS_SECRET_ACCESS_KEY",
	"AWS_ENDPOINT",
	"AWS_REGION",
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

	if (process.env.SECRETS_ENCRYPTION_KEY) {
		try {
			decodeSecretEncryptionKey(process.env.SECRETS_ENCRYPTION_KEY);
		} catch (error) {
			if (requireAll) throw error;
			console.warn(`[env] Invalid SECRETS_ENCRYPTION_KEY: ${(error as Error).message}`);
		}
	}

	// Validate formats at startup; Lite does not require a hosted S2 access token.
	getS2Config();
}
