import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
// import { inArray } from "drizzle-orm";
import { autumn } from "@server/features/billing";
// import { invalidatePresenceAuthorization } from "@server/features/presence/fanout";
import {
	sendChangeEmailConfirmationEmail,
	sendDeleteAccountVerificationEmail,
	sendEmail,
	sendOrganizationInvitationEmail,
	sendPasswordChangedEmail,
	sendResetPasswordEmail,
	sendVerificationEmail,
} from "@server/infra/email";
import { getWebUrl } from "@server/infra/portless";
import { usernamePluginOptions } from "@server/protocol/username";
import { autumn as autumnPlugin } from "autumn-js/better-auth";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { admin, bearer, openAPI, organization, username } from "better-auth/plugins";
import { deviceAuthorization } from "better-auth/plugins/device-authorization";
import { z } from "zod";
import { agentAuthPlugin } from "./agents";
import { avatarPlugin, captureDeletedUserAvatars, cleanupDeletedUserAvatars } from "./avatar";
import { authEmailNotificationsPlugin } from "./email-notifications";

export const auth = betterAuth({
	appName: "yello",
	baseURL: process.env.BETTER_AUTH_URL || getWebUrl(),
	secret: process.env.BETTER_AUTH_SECRET || undefined,
	database: drizzleAdapter(db, { provider: "pg", schema }),
	advanced: {
		database: {
			// Generate UUIDs without enabling Better Auth's UUID-only ID transform.
			// Agent Auth rotates host primary keys to JWK thumbprint strings. The Better
			// Auth generator cannot infer this callback's UUID output and emits text for
			// every ID, so Yello's Drizzle schema is authoritative; do not apply that
			// generated schema blindly.
			generateId: () => crypto.randomUUID(),
			joins: true,
		},
	},
	plugins: [
		{
			id: "user-public",
			schema: {
				user: {
					fields: {
						public: {
							type: "boolean",
							required: false,
							input: false,
							defaultValue: false,
						},
						bio: {
							type: "string",
							required: false,
							input: true,
							validator: {
								input: z.string().trim().max(500).nullable().optional(),
							},
							transform: {
								input: (value) => (typeof value === "string" ? value.trim() || null : value),
							},
						},
					},
				},
			},
		},
		...agentAuthPlugin,
		avatarPlugin(),
		authEmailNotificationsPlugin(),
		bearer(),
		admin(),
		openAPI(),
		username(usernamePluginOptions),
		deviceAuthorization({
			verificationUri: `${getWebUrl()}/device/authorize`,
			validateClient: (clientId) => clientId === "yello-cli",
		}),
		organization({
			teams: { enabled: true, defaultTeam: { enabled: false } },
			sendInvitationEmail: async (data) => {
				const inviterName = data.inviter.user.name || data.organization.name;
				await sendOrganizationInvitationEmail(data.email, {
					inviterName,
					inviterEmail: data.inviter.user.email,
					organizationName: data.organization.name,
					organizationLogoURL: data.organization.logo,
					role: data.role,
					url: `${getWebUrl()}/invitations/${data.id}`,
				});
			},
			allowUserToCreateOrganization: async (user) => {
				const agentQuota = await autumn.check({
					customerId: user.id,
					featureId: "organization",
				});
				return agentQuota.allowed;
			},
		}),
		autumnPlugin({ customerScope: "user_and_organization" }),
	],
	user: {
		changeEmail: {
			enabled: true,
			sendChangeEmailConfirmation: async ({ user, newEmail, url }) => {
				await sendChangeEmailConfirmationEmail(user.email, { newEmail, url });
			},
		},
		deleteUser: {
			enabled: true,
			sendDeleteAccountVerification: async ({ user, url }) => {
				await sendDeleteAccountVerificationEmail(user.email, url);
			},
			beforeDelete: captureDeletedUserAvatars,
			afterDelete: cleanupDeletedUserAvatars,
		},
	},
	hooks: {
		before: createAuthMiddleware(async (ctx) => {
			const username = ctx.body?.username;
			if (ctx.path === "/sign-up/email" && (typeof username !== "string" || username.trim() === "")) {
				throw new APIError("BAD_REQUEST", { message: "Username is required" });
			}
		}),
	},
	// Signup Methods
	emailAndPassword: {
		enabled: true,
		requireEmailVerification: true,
		sendResetPassword: async ({ user, url, token: _token }, _request) => {
			await sendResetPasswordEmail(user.email, url);
		},
		onPasswordReset: async ({ user }, _request) => {
			await sendPasswordChangedEmail(user.email, `${getWebUrl()}/dashboard/settings/security`);
		},
		onExistingUserSignUp: async ({ user }, _request) => {
			await sendEmail(
				user.email,
				"You already have a Yello account",
				[
					"Someone (probably you) tried to sign up for Yello with this email address, but it already has an account.",
					"",
					`Sign in instead: ${getWebUrl()}/sign-in`,
					`Forgot your password? Use "Forgot your password?" on the sign-in page to reset it.`,
					"",
					"If this wasn't you, you can ignore this email — no account details were shared.",
				].join("\n"),
			);
		},
	},
	emailVerification: {
		sendOnSignUp: true,
		sendVerificationEmail: async ({ user, url, token: _token }, _request) => {
			const webUrl = getWebUrl();
			const originalUrl = new URL(url);
			const verifyUrl = `${webUrl}/verify-email?token=${originalUrl.searchParams.get("token")}&callbackURL=${encodeURIComponent(originalUrl.searchParams.get("callbackURL") || "/sign-in")}`;
			await sendVerificationEmail(user.email, verifyUrl);
		},
	},
});
