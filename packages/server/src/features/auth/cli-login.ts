import { db } from "@server/db";
import { user } from "@server/db/schema";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

/** Device codes are consumed at login; retain the milestone independently of session expiry. */
export async function recordCliLogin(session: { userId: string }, context: { path?: string; body?: unknown } | null) {
	if (context?.path !== "/device/token") return;
	const request = z.object({ client_id: z.literal("yello-cli") }).safeParse(context.body);

	if (!request.success) return;
	await recordCliLoginForUser(session.userId);
}

async function recordCliLoginForUser(userId: string) {
	await db
		.update(user)
		.set({ cliLoggedInAt: new Date() })
		.where(and(eq(user.id, userId), isNull(user.cliLoggedInAt)));
}

const validatedSession = z.object({ session: z.object({ userId: z.string() }) });

/** Observe saved CLI credentials, including sessions created before the milestone existed. */
export const cliLoginPlugin = () =>
	({
		id: "cli-login",
		hooks: {
			before: [
				{
					matcher: (context) => context.path === "/get-session",
					handler: createAuthMiddleware(async (context) => {
						const headers = context.request?.headers ?? context.headers;

						// Run before bearer() converts the credential into a session cookie.
						// A browser cookie must not turn an invalid bearer into completion.
						return {
							context: {
								context: {
									cliLoginFromBearer:
										/^Bearer\s+\S/i.test(headers?.get("authorization") ?? "") && !headers?.get("cookie"),
								},
							},
						};
					}),
				},
			],
			after: [
				{
					matcher: (context) => context.path === "/get-session",
					handler: createAuthMiddleware(async (context) => {
						if (!("cliLoginFromBearer" in context.context) || context.context.cliLoginFromBearer !== true) return;
						const result = validatedSession.safeParse(context.context.returned);

						if (result.success) await recordCliLoginForUser(result.data.session.userId);
					}),
				},
			],
		},
	}) satisfies BetterAuthPlugin;
