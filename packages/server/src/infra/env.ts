/**
 * Startup environment validation. Call from long-lived entrypoints (server, workers)
 * so misconfigured deployments fail fast instead of erroring on first use.
 */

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
	"AWS_BUCKET",
	"AWS_ACCESS_KEY_ID",
	"AWS_SECRET_ACCESS_KEY",
	"AWS_ENDPOINT",
	"AWS_REGION",
	"AUTUMN_SECRET_KEY",
	"RESEND_API_KEY",
] as const;

const SERVER_RECOMMENDED = ["TURBOPUFFER_API_KEY", "OPENAI_API_KEY", "WEB_URL"] as const;

const EXTERNAL_SYNC_WORKER_REQUIRED_IN_PRODUCTION = ["DATABASE_URL", "S2_BASIN", "S2_ACCESS_TOKEN"] as const;

export type EnvValidationProfile = "server" | "external-sync-worker";

const VALIDATION_PROFILES = {
	server: {
		required: SERVER_REQUIRED_IN_PRODUCTION,
		recommended: SERVER_RECOMMENDED,
	},
	"external-sync-worker": {
		required: EXTERNAL_SYNC_WORKER_REQUIRED_IN_PRODUCTION,
		recommended: [],
	},
} as const satisfies Record<EnvValidationProfile, { required: readonly string[]; recommended: readonly string[] }>;

export function validateEnv(options: { requireAll?: boolean; profile?: EnvValidationProfile } = {}) {
	const requireAll = options.requireAll ?? process.env.NODE_ENV === "production";
	const profile = VALIDATION_PROFILES[options.profile ?? "server"];

	const missingRequired = profile.required.filter((name) => !process.env[name]);
	const missingRecommended = profile.recommended.filter((name) => !process.env[name]);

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
}
