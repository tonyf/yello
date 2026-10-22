import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { createEmailVerificationToken } from "better-auth/api";
import { eq } from "drizzle-orm";

mock.module("../src/infra/email", () => ({
	sendVerificationEmail: async () => {},
	sendResetPasswordEmail: async () => {},
	sendPasswordChangedEmail: async () => {},
	sendExistingAccountEmail: async () => {},
	sendOrganizationInvitationEmail: async () => {},
	sendChangeEmailConfirmationEmail: async () => {},
	sendDeleteAccountVerificationEmail: async () => {},
	sendConnectionRequestEmail: async () => {},
	sendEmail: async () => {},
}));

const databaseUrl = process.env.SIGNUP_BROWSER_TEST_DATABASE_URL;

if (!databaseUrl?.match(/\/yello_signup_browser_test(?:\?|$)/))
	throw new Error("SIGNUP_BROWSER_TEST_DATABASE_URL must target the dedicated yello_signup_browser_test database");

// Sign-up and verification emails are captured, not sent.
const base = "http://localhost:3000";

const secret = "signup-browser-secret-0123456789abcdef";

let auth: (typeof import("../src/features/auth/auth"))["auth"];

let db: (typeof import("../src/db"))["db"];

let dbPool: (typeof import("../src/db"))["dbPool"];

let schema: typeof import("../src/db/schema");

beforeAll(async () => {
	process.env.DATABASE_URL = databaseUrl;
	process.env.BETTER_AUTH_URL = base;
	process.env.BETTER_AUTH_SECRET = secret;
	process.env.WEB_URL = base;
	({ db, dbPool } = await import("../src/db"));
	schema = await import("../src/db/schema");
	({ auth } = await import("../src/features/auth/auth"));
});

afterAll(async () => dbPool.close());

function cookiesOf(response: Response) {
	return response.headers
		.getSetCookie()
		.map((c) => c.split(";")[0])
		.filter((c) => !c.endsWith("="))
		.join("; ");
}

async function signUp(email: string) {
	const response = await auth.handler(
		new Request(`${base}/api/auth/sign-up/email`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: base },
			body: JSON.stringify({ email, password: "a-strong-test-password-91!", name: "" }),
		}),
	);

	expect(response.status).toBe(200);

	return cookiesOf(response);
}

async function verify(email: string, cookie: string) {
	const token = await createEmailVerificationToken(secret, email);

	const response = await auth.handler(
		new Request(`${base}/api/auth/verify-email?token=${token}`, { headers: cookie ? { cookie } : {} }),
	);

	return { status: response.status, setCookie: response.headers.getSetCookie().join("\n") };
}

test("the browser that signed up is signed in when it verifies", async () => {
	const email = `a-${crypto.randomUUID()}@example.test`;
	const cookie = await signUp(email);
	expect(cookie).toContain("signup_browser");
	const result = await verify(email, cookie);
	expect(result.status).toBe(200);
	expect(result.setCookie).toContain("session_token=");
	expect(result.setCookie).toMatch(/signup_browser=;/);
});

test("another browser verifies without a session", async () => {
	const email = `b-${crypto.randomUUID()}@example.test`;
	await signUp(email);
	const result = await verify(email, "");
	expect(result.status).toBe(200);
	expect(result.setCookie).not.toContain("session_token=");
	const [row] = await db.select().from(schema.user).where(eq(schema.user.email, email));
	expect(row?.emailVerified).toBe(true);
});

test("a signup cookie for another account does not sign in the verified one", async () => {
	const attacker = `c-${crypto.randomUUID()}@example.test`;
	const victim = `d-${crypto.randomUUID()}@example.test`;
	const attackerCookie = await signUp(attacker);
	await signUp(victim);
	const result = await verify(victim, attackerCookie);
	expect(result.status).toBe(200);
	expect(result.setCookie).not.toContain("session_token=");
});
