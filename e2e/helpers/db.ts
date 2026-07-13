import { createHash, randomBytes } from "node:crypto";
import { Client } from "pg";

async function withDb<T>(fn: (client: Client) => Promise<T>): Promise<T> {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) {
		throw new Error("DATABASE_URL must be set for e2e tests");
	}
	const client = new Client({ connectionString: databaseUrl });
	await client.connect();
	try {
		return await fn(client);
	} finally {
		await client.end();
	}
}

/**
 * Seed a signup invite (production keeps signup invite-gated, so the golden path uses the
 * real invite flow) and return the raw token for /sign-up?invite=<token>.
 */
export async function seedSignupInvite(email: string): Promise<string> {
	const token = randomBytes(32).toString("base64url");
	const tokenHash = createHash("sha256").update(token).digest("hex");

	return withDb(async (client) => {
		const inviterId = `e2e-inviter-${randomBytes(6).toString("hex")}`;
		await client.query(
			'INSERT INTO "user" (id, name, username, email, email_verified, created_at, updated_at) VALUES ($1, $2, $3, $4, true, now(), now())',
			[inviterId, "E2E Inviter", inviterId, `${inviterId}@example.test`],
		);
		await client.query(
			`INSERT INTO account_signup_invite (id, email, token_hash, invited_by_user_id, status, expires_at, created_at, updated_at)
			 VALUES ($1, $2, $3, $4, 'pending', now() + interval '1 day', now(), now())`,
			[crypto.randomUUID(), email.toLowerCase(), tokenHash, inviterId],
		);
		return token;
	});
}

/**
 * Direct database access for test orchestration that has no UI path in CI
 * (email verification — there is no mailbox to click through).
 */
export async function markEmailVerified(email: string) {
	await withDb(async (client) => {
		const result = await client.query('UPDATE "user" SET email_verified = true WHERE email = $1', [email]);
		if (result.rowCount !== 1) {
			throw new Error(`expected to verify exactly one user for ${email}, matched ${result.rowCount}`);
		}
	});
}
