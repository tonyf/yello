import { apiKey } from "@better-auth/api-key";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import {
	sendCollaboratorInviteEmail,
	sendEmail,
	sendResetPasswordEmail,
	sendVerificationEmail,
} from "@server/infra/email";
import { getPortlessTrustedOrigins, getWebUrl } from "@server/infra/portless";
import { autumn } from "autumn-js/better-auth";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { admin, openAPI, organization, username } from "better-auth/plugins";
import { deviceAuthorization } from "better-auth/plugins/device-authorization";
import { agentAuthPlugin, yelloAgentFieldsPlugin } from "./agents";

export const auth = betterAuth({
	appName: "yello",
	baseURL: process.env.BETTER_AUTH_URL || getWebUrl(),
	secret: process.env.BETTER_AUTH_SECRET || undefined,
	trustedOrigins: [
		process.env.BETTER_AUTH_URL || "http://localhost:3000",
		...(process.env.ALLOWED_ORIGINS?.split(",") || []),
		"http://localhost:5173",
		...getPortlessTrustedOrigins(),
	],
	// Database adapter
	database: drizzleAdapter(db, {
		provider: "pg",
		schema,
	}),
	// Plugins
	plugins: [
		admin(),
		openAPI(),
		username(),
		agentAuthPlugin,
		yelloAgentFieldsPlugin,
		deviceAuthorization({
			verificationUri: `${getWebUrl()}/device/authorize`,
			validateClient: (clientId) => clientId === "yello-tui",
			// better-auth requires the schema key to be present (zod nonoptional bug); {} is a no-op merge.
			schema: {},
		}),
		apiKey([
			// This is for users only
			{
				configId: "default",
				defaultPrefix: "yl_",
			},
		]),
		organization({
			teams: { enabled: true, defaultTeam: { enabled: false } },
			sendInvitationEmail: async (data) => {
				const inviterName = data.inviter.user.name || data.organization.name;
				await sendCollaboratorInviteEmail(data.email, {
					inviterName,
					inviteUrl: `${getWebUrl()}/invitations/${data.id}`,
				});
			},
			allowUserToCreateOrganization: async (user) => {
				// const subscription = await getSubscription(user.id);
				return true;
			},
		}),
		autumn({ customerScope: "user_and_organization" }),
	],
	// Signup Methods
	emailAndPassword: {
		enabled: true,
		requireEmailVerification: true,
		sendResetPassword: async ({ user, url, token: _token }, _request) => {
			await sendResetPasswordEmail(user.email, url);
		},
		// With requireEmailVerification, Better Auth returns a synthetic success for sign-ups
		// with an existing email (anti-enumeration). Tell the real account owner what happened
		// so they aren't left waiting for a verification email that will never arrive.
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
