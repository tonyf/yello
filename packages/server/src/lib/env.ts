/**
 * Startup environment validation. Call from long-lived entrypoints (server, workers)
 * so misconfigured deployments fail fast instead of erroring on first use.
 */

import { decodeSecretEncryptionKey } from "@/lib/secret-encryption";

const REQUIRED_IN_PRODUCTION = [
	"DATABASE_URL",
	"BETTER_AUTH_SECRET",
	"BETTER_AUTH_URL",
	"S2_BASIN",
	"S2_ACCESS_TOKEN",
	"CHAT_MESSAGE_SIGNING_PRIVATE_JWK",
	"SECRETS_ENCRYPTION_KEY",
] as const;

const RECOMMENDED = [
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

export function validateEnv(options: { requireAll?: boolean } = {}) {
	const requireAll = options.requireAll ?? process.env.NODE_ENV === "production";

	const missingRequired = REQUIRED_IN_PRODUCTION.filter((name) => !process.env[name]);
	const missingRecommended = RECOMMENDED.filter((name) => !process.env[name]);

	if (missingRecommended.length > 0) {
		console.warn(`[env] Missing optional configuration (degraded features): ${missingRecommended.join(", ")}`);
	}

	if (missingRequired.length === 0) {
		try {
			decodeSecretEncryptionKey(process.env.SECRETS_ENCRYPTION_KEY as string);
		} catch (error) {
			if (requireAll) throw error;
			console.warn(`[env] Invalid SECRETS_ENCRYPTION_KEY: ${(error as Error).message}`);
		}
		return;
	}

	if (requireAll) {
		throw new Error(`[env] Missing required environment variables: ${missingRequired.join(", ")}`);
	}
	console.warn(`[env] Missing environment variables (required in production): ${missingRequired.join(", ")}`);
}
