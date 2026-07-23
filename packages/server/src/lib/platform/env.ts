/**
 * Startup environment validation. Call from long-lived entrypoints (server, workers)
 * so misconfigured deployments fail fast instead of erroring on first use.
 */

import { decodeSecretEncryptionKey } from "@server/lib/platform/secret-encryption";

const SERVER_REQUIRED_IN_PRODUCTION = [
	"DATABASE_URL",
	"BETTER_AUTH_SECRET",
	"BETTER_AUTH_URL",
	"S2_BASIN",
	"S2_ACCESS_TOKEN",
	"CHAT_MESSAGE_SIGNING_PRIVATE_JWK",
	"SECRETS_ENCRYPTION_KEY",
] as const;

const SERVER_RECOMMENDED = [
	"REDIS_URL",
	"TURBOPUFFER_API_KEY",
	"OPENAI_API_KEY",
	"RESEND_API_KEY",
	"WEB_URL",
	// Billing (Autumn over Stripe). Without it, plan gates fail open (everything
	// allowed) so dev/self-host runs unbilled. Promote to REQUIRED_IN_PRODUCTION
	// once billing is live.
	"AUTUMN_SECRET_KEY",
] as const;

const WEBHOOK_WORKER_REQUIRED_IN_PRODUCTION = ["DATABASE_URL", "SECRETS_ENCRYPTION_KEY"] as const;
const EXTERNAL_SYNC_WORKER_REQUIRED_IN_PRODUCTION = ["DATABASE_URL", "S2_BASIN", "S2_ACCESS_TOKEN"] as const;

export type EnvValidationProfile = "server" | "webhook-worker" | "external-sync-worker";

const VALIDATION_PROFILES = {
	server: {
		required: SERVER_REQUIRED_IN_PRODUCTION,
		recommended: SERVER_RECOMMENDED,
	},
	"webhook-worker": {
		required: WEBHOOK_WORKER_REQUIRED_IN_PRODUCTION,
		recommended: [],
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
