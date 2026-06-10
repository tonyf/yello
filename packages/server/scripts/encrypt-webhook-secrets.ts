/**
 * One-time backfill: encrypt plaintext webhook signing secrets in place.
 * Requires SECRETS_ENCRYPTION_KEY. Safe to re-run (already-encrypted rows are skipped).
 *
 *   bun run --cwd packages/server scripts/encrypt-webhook-secrets.ts
 */
import "dotenv/config";
import { eq } from "drizzle-orm";
import { db, dbPool } from "@/db";
import * as schema from "@/db/schema";
import { encryptSecret, isEncryptedSecret } from "@/lib/secret-encryption";

if (!process.env.SECRETS_ENCRYPTION_KEY) {
	console.error("SECRETS_ENCRYPTION_KEY must be set to run this backfill.");
	process.exit(1);
}

const rows = await db
	.select({ id: schema.agentWebhookEndpoint.id, signingSecret: schema.agentWebhookEndpoint.signingSecret })
	.from(schema.agentWebhookEndpoint);

let migrated = 0;
let skipped = 0;
for (const row of rows) {
	if (isEncryptedSecret(row.signingSecret)) {
		skipped++;
		continue;
	}
	await db
		.update(schema.agentWebhookEndpoint)
		.set({ signingSecret: await encryptSecret(row.signingSecret) })
		.where(eq(schema.agentWebhookEndpoint.id, row.id));
	migrated++;
}

console.info(`[encrypt-webhook-secrets] migrated ${migrated}, already encrypted ${skipped}, total ${rows.length}`);
await dbPool.end();
