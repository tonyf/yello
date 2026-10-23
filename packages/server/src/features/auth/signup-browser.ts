import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { expireCookie, setSessionCookie } from "better-auth/cookies";
import { decodeJwt } from "jose";
import { z } from "zod";

const SIGNUP_COOKIE = "signup_browser";

const signedUp = z.object({ user: z.object({ id: z.string() }) });

const verified = z.object({ status: z.literal(true) });

/**
 * Opening a verification link signs the person in only in the browser that signed up.
 *
 * Better Auth's autoSignInAfterVerification signs in whoever opens the link. Someone who
 * registers another person's address first would then hand that person a session on an
 * account whose password the registrant chose. A signed cookie set at sign-up ties the
 * shortcut to the browser that created the account. Any other browser verifies and then
 * signs in normally.
 */
export const signupBrowserPlugin = () =>
	({
		id: "signup-browser",
		hooks: {
			after: [
				{
					matcher: (context) => context.path === "/sign-up/email",
					handler: createAuthMiddleware(async (context) => {
						const result = signedUp.safeParse(context.context.returned);

						if (!result.success) return;
						const cookie = context.context.createAuthCookie(SIGNUP_COOKIE, { maxAge: 60 * 60 * 24 });
						await context.setSignedCookie(
							cookie.name,
							result.data.user.id,
							context.context.secret,
							cookie.attributes,
						);
					}),
				},
				{
					matcher: (context) => context.path === "/verify-email",
					handler: createAuthMiddleware(async (context) => {
						const cookie = context.context.createAuthCookie(SIGNUP_COOKIE);
						const userId = await context.getSignedCookie(cookie.name, context.context.secret);

						/*
						 * Only a successful verification in the signing-up browser continues.
						 */
						if (!userId || !verified.safeParse(context.context.returned).success) return;

						/*
						 * Better Auth already validated the token; its email names the verified account.
						 * The cookie's account must be that account, and now verified.
						 */
						const { email } = z
							.object({ email: z.string() })
							.parse(decodeJwt(z.string().parse(context.query?.token)));

						const user = await context.context.internalAdapter.findUserById(userId);

						if (!user || user.email !== email.toLowerCase() || !user.emailVerified) return;

						expireCookie(context, cookie);

						const current = await getSessionFromCtx(context);

						if (current?.user.id === user.id) return;

						/*
						 * The email is already verified. If no session can be made (a ban, a storage
						 * error), the person signs in as usual instead of seeing a failed verification.
						 */
						const session = await context.context.internalAdapter.createSession(user.id).catch(() => null);

						if (!session) return;
						await setSessionCookie(context, { session, user });
					}),
				},
			],
		},
	}) satisfies BetterAuthPlugin;
