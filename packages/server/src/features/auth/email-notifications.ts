import { sendPasswordChangedEmail } from "@server/infra/email";
import { getWebUrl } from "@server/infra/portless";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";

/**
 * Better Auth exposes `onPasswordReset` for reset-token flows, but not an
 * equivalent callback for an authenticated password change. Keep that missing
 * notification at the auth boundary rather than coupling it to a web client.
 */
export const authEmailNotificationsPlugin = () =>
	({
		id: "auth-email-notifications",
		hooks: {
			after: [
				{
					matcher: (context) => context.path === "/change-password",
					handler: createAuthMiddleware(async (context) => {
						const email = context.context.session?.user.email;

						if (email) {
							await sendPasswordChangedEmail(email, `${getWebUrl()}/dashboard/settings/security`);
						}
					}),
				},
			],
		},
	}) satisfies BetterAuthPlugin;
