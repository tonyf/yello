import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { eq } from "drizzle-orm";

const databaseUrl = process.env.MAGIC_LINK_TEST_DATABASE_URL;

if (!databaseUrl?.match(/\/yello_magic_link_test(?:\?|$)/))
	throw new Error("MAGIC_LINK_TEST_DATABASE_URL must target the dedicated yello_magic_link_test database");

const sent: { email: string; url: string }[] = [];

// Sign-in links are captured, not sent.
mock.module("../src/infra/email", () => ({
	sendMagicLinkEmail: async (email: string, url: string) => void sent.push({ email, url }),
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

const base = "http://localhost:3000";

let auth: (typeof import("../src/features/auth/auth"))["auth"];

let db: (typeof import("../src/db"))["db"];

let dbPool: (typeof import("../src/db"))["dbPool"];

let schema: typeof import("../src/db/schema");

beforeAll(async () => {
	process.env.DATABASE_URL = databaseUrl;
	process.env.BETTER_AUTH_URL = base;
	process.env.BETTER_AUTH_SECRET = "magic-link-secret-0123456789abcdef";
	process.env.WEB_URL = base;
	({ db, dbPool } = await import("../src/db"));
	schema = await import("../src/db/schema");
	({ auth } = await import("../src/features/auth/auth"));
});

afterAll(async () => dbPool.close());

test("a magic link creates a verified account and signs it in on first use only", async () => {
	const email = `link-${crypto.randomUUID()}@example.test`;

	const request = await auth.handler(
		new Request(`${base}/api/auth/sign-in/magic-link`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: base },
			body: JSON.stringify({ email, callbackURL: "/dashboard", errorCallbackURL: "/auth/sign-in" }),
		}),
	);

	expect(request.status).toBe(200);
	const sentLink = sent.find((message) => message.email === email);
	expect(sentLink).toBeDefined();

	// The email points at the web confirmation page; its Sign in button opens the verify endpoint.
	const confirmation = new URL(sentLink?.url ?? "");
	expect(confirmation.pathname).toBe("/sign-in-link");
	const link = { url: `${base}/api/auth/magic-link/verify?${new URLSearchParams(confirmation.hash.slice(1))}` };

	const verify = await auth.handler(new Request(link.url));

	expect(verify.status).toBe(302);
	expect(verify.headers.get("location")).toBe(`${base}/dashboard`);
	expect(verify.headers.getSetCookie().join("\n")).toContain("session_token=");

	const [user] = await db.select().from(schema.user).where(eq(schema.user.email, email));
	expect(user?.emailVerified).toBe(true);

	// The token is single-use.
	const replay = await auth.handler(new Request(link.url));
	expect(replay.headers.getSetCookie().join("\n")).not.toContain("session_token=");
	expect(replay.headers.get("location")).toBe(`${base}/auth/sign-in?error=INVALID_TOKEN`);
});

test("an encoded continuation survives verification intact", async () => {
	const email = `continuation-${crypto.randomUUID()}@example.test`;
	const continuation = "/auth/redirect?redirectTo=%2Fdevice%2Fauthorize%3Fuser_code%3DABCD-1234%26client%3Dcli";

	await auth.handler(
		new Request(`${base}/api/auth/sign-in/magic-link`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: base },
			body: JSON.stringify({ email, callbackURL: continuation }),
		}),
	);

	const confirmation = new URL(sent.find((message) => message.email === email)?.url ?? "");

	const verify = await auth.handler(
		new Request(`${base}/api/auth/magic-link/verify?${new URLSearchParams(confirmation.hash.slice(1))}`),
	);

	// Better Auth 1.7.1 decoded the callback twice, splitting the nested device URL (patched; upstream #11174).
	expect(verify.headers.get("location")).toBe(`${base}${continuation}`);
});
