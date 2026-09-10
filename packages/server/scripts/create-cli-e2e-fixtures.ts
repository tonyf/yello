import { randomBytes } from "node:crypto";
import { makeSignature } from "better-auth/crypto";

const DATABASE_MARKER = "yello_cli_e2e";

const COOKIE_NAME = "better-auth.session_token";

function fail(message: string): never {
	throw new Error(`CLI E2E fixture guard failed: ${message}`);
}

function assertGuards(): string {
	if (process.env.NODE_ENV !== "e2e") fail("NODE_ENV must be e2e");

	if (process.env.YELLO_E2E_FIXTURES !== "1") fail("YELLO_E2E_FIXTURES must be 1");
	const databaseUrl = process.env.DATABASE_URL;

	if (!databaseUrl) fail("DATABASE_URL is required");
	let url: URL;

	try {
		url = new URL(databaseUrl);
	} catch {
		fail("DATABASE_URL must be a valid URL");
	}

	if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
		fail("DATABASE_URL must use the postgres or postgresql protocol");
	}

	const databaseName = decodeURIComponent(url.pathname.replace(/^\//, ""));

	if (!databaseName || databaseName.includes("/") || !databaseName.toLowerCase().includes(DATABASE_MARKER)) {
		fail(`database name must contain ${DATABASE_MARKER}`);
	}

	const runId = (process.argv[2] ?? process.env.YELLO_E2E_RUN_ID ?? "").trim();

	if (!/^[a-f0-9]{4,12}$/.test(runId)) fail("run ID must be 4-12 lowercase hexadecimal characters");

	if (!process.env.BETTER_AUTH_SECRET) fail("BETTER_AUTH_SECRET is required to sign session cookies");

	return runId;
}

async function signedCookie(token: string): Promise<string> {
	const secret = process.env.BETTER_AUTH_SECRET;

	if (!secret) fail("BETTER_AUTH_SECRET is required to sign session cookies");
	const signature = await makeSignature(token, secret);

	return `${COOKIE_NAME}=${token}.${signature}`;
}

async function main(): Promise<void> {
	const runId = assertGuards();
	const [{ db, dbPool }, schema] = await Promise.all([import("../src/db"), import("../src/db/schema")]);

	try {
		const now = new Date();
		const expiresAt = new Date(now.getTime() + 2 * 60 * 60 * 1000);

		const fixtures = await db.transaction(async (transaction) => {
			async function createHuman(key: "alice" | "bob", displayName: string) {
				const username = `${key}-${runId}`;
				const email = `${username}@example.test`;

				const [createdUser] = await transaction
					.insert(schema.user)
					.values({
						name: `${displayName} E2E ${runId}`,
						username,
						displayUsername: username,
						email,
						emailVerified: true,
						public: true,
						banned: false,
						createdAt: now,
						updatedAt: now,
					})
					.returning({ id: schema.user.id });

				if (!createdUser) throw new Error(`Unable to create ${key} fixture user`);
				const token = randomBytes(32).toString("base64url");
				await transaction.insert(schema.session).values({
					token,
					userId: createdUser.id,
					createdAt: now,
					updatedAt: now,
					expiresAt,
				});

				return {
					userId: createdUser.id,
					username,
					email,
					cookie: await signedCookie(token),
				};
			}

			return {
				alice: await createHuman("alice", "Alice"),
				bob: await createHuman("bob", "Bob"),
			};
		});

		process.stdout.write(`${JSON.stringify(fixtures)}\n`);
	} finally {
		await dbPool.close({ timeout: 1 });
	}
}

try {
	await main();
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
}
