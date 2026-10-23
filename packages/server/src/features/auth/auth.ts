import { apiKey } from "@better-auth/api-key";
import { closeBillingScope, prepareUserBillingClosure } from "@server/features/billing-closure";
import { hostedMcpConfig } from "@server/features/mcp/hosted-config";
import { createHostedOAuthPlugins, HOSTED_OAUTH_DISABLED_PATHS } from "@server/features/mcp/hosted-oauth";
// import { inArray } from "drizzle-orm";
import { organizationCreationAccess } from "@server/features/organization-billing";
// import { invalidatePresenceAuthorization } from "@server/features/presence/fanout";
import {
	sendChangeEmailConfirmationEmail,
	sendDeleteAccountVerificationEmail,
	sendExistingAccountEmail,
	sendMagicLinkEmail,
	sendOrganizationInvitationEmail,
	sendPasswordChangedEmail,
	sendResetPasswordEmail,
	sendVerificationEmail,
} from "@server/infra/email";
import { getWebUrl } from "@server/infra/portless";
import { API_KEY_PREFIX } from "@server/protocol/api-keys";
import { usernamePluginOptions } from "@server/protocol/username";
import { type BetterAuthOptions, betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { admin, bearer, magicLink, openAPI, organization, username } from "better-auth/plugins";
import { deviceAuthorization } from "better-auth/plugins/device-authorization";
import { z } from "zod";
import { agentAuthPlugin } from "./agents";
import { identifyAnalyticsUser } from "./analytics";
import { avatarPlugin, captureDeletedUserAvatars, cleanupDeletedUserAvatars } from "./avatar";
import { billingPlugin } from "./billing-plugin";
import { cliLoginPlugin, recordCliLogin } from "./cli-login";
import { authEmailNotificationsPlugin } from "./email-notifications";
import { seatAwareAdapter } from "./seat-adapter";
import { signupBrowserPlugin } from "./signup-browser";
import { recordAccountCreation, validateSignupLegalAcceptance } from "./signup-legal";

const socialProviders: NonNullable<BetterAuthOptions["socialProviders"]> = {};

if (process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET)
	socialProviders.github = {
		clientId: process.env.GITHUB_CLIENT_ID,
		clientSecret: process.env.GITHUB_CLIENT_SECRET,
		requireEmailVerification: true,
	};

if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET)
	socialProviders.google = {
		clientId: process.env.GOOGLE_CLIENT_ID,
		clientSecret: process.env.GOOGLE_CLIENT_SECRET,
		requireEmailVerification: true,
	};

export const auth = betterAuth({
	appName: "yello",
	baseURL: process.env.BETTER_AUTH_URL || getWebUrl(),
	secret: process.env.BETTER_AUTH_SECRET || undefined,
	trustedOrigins: hostedMcpConfig ? [new URL(hostedMcpConfig.ownerApprovalPage).origin] : undefined,
	database: seatAwareAdapter(),
	// API keys are managed only through /api/api-keys, which sets scopes and org server-side.
	disabledPaths: [
		...(hostedMcpConfig ? HOSTED_OAUTH_DISABLED_PATHS : []),
		"/api-key/create",
		"/api-key/get",
		"/api-key/update",
		"/api-key/delete",
		"/api-key/list",
		"/api-key/delete-all-expired-api-keys",
	],
	// OAuth and magic-link failures return to sign-in, which explains the error code.
	onAPIError: { errorURL: `${getWebUrl()}/auth/sign-in` },
	databaseHooks: {
		session: {
			create: {
				after: async (session, context) => {
					await recordCliLogin(session, context);
					await identifyAnalyticsUser(session.userId);
				},
			},
		},
		user: {
			create: {
				before: async (user, context) => {
					// A provider account can only create a user for an address the provider verified.
					// Otherwise a GitHub account with someone else's unverified email could claim it.
					if (context?.path.startsWith("/callback/") && !user.emailVerified)
						throw new APIError("FORBIDDEN", {
							code: "email_not_verified",
							message: "Verify this email with your provider, or sign up with email instead.",
						});

					return validateSignupLegalAcceptance(user, context);
				},
				after: async (user, context) => {
					await identifyAnalyticsUser(user.id);
					await recordAccountCreation(user, context);
				},
			},
			update: {
				after: async (user) => {
					await identifyAnalyticsUser(user.id);
				},
			},
		},
	},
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
		...(hostedMcpConfig ? createHostedOAuthPlugins(hostedMcpConfig) : []),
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
								input: (value) => {
									const parsed = z.string().safeParse(value);

									return parsed.success ? parsed.data.trim() || null : value;
								},
							},
						},
					},
				},
			},
		},
		...agentAuthPlugin,
		avatarPlugin(),
		authEmailNotificationsPlugin(),
		cliLoginPlugin(),
		signupBrowserPlugin(),
		// Passwordless sign-in. A link creates the account on first use, so there is no password for
		// someone who registered the address first to keep.
		magicLink({
			expiresIn: 60 * 10,
			storeToken: "hashed",
			// Mail scanners open links before people do, and opening the verify URL uses up the token.
			// The email points at a page with a Sign in button, so only a person's click signs in. The
			// token rides in the fragment so it never reaches server logs.
			sendMagicLink: async ({ email, url }) => {
				await sendMagicLinkEmail(email, `${getWebUrl()}/sign-in-link#${new URL(url).searchParams}`);
			},
		}),
		bearer(),
		admin(),
		openAPI(),
		username(usernamePluginOptions),
		deviceAuthorization({
			verificationUri: `${getWebUrl()}/device/authorize`,
			validateClient: (clientId) => clientId === "yello-cli",
		}),
		organization({
			organizationHooks: {
				beforeDeleteOrganization: async ({ organization }) => closeBillingScope(organization.id, "organization"),
			},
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
				return (await organizationCreationAccess(user)).allowed;
			},
		}),
		billingPlugin(),
		// Keys resolve to their owner in setupAuth, never to a Better Auth session.
		// Route rate limits already key by user; the plugin default is 10 requests a day.
		apiKey({
			enableMetadata: true,
			rateLimit: { enabled: false },
			// The stored display start must reach past the shared prefix to tell keys apart.
			startingCharactersConfig: { charactersLength: API_KEY_PREFIX.length + 6 },
		}),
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
			beforeDelete: async (user) => {
				await prepareUserBillingClosure(user.id);
				await captureDeletedUserAvatars(user);
			},
			afterDelete: cleanupDeletedUserAvatars,
		},
	},
	// Human profiles are completed during first-sign-in onboarding.
	// Signup Methods
	// Each provider turns on when its credentials are configured; the web app lists the same
	// providers through VITE_SOCIAL_PROVIDERS.
	socialProviders,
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
			await sendExistingAccountEmail(user.email, `${getWebUrl()}/auth/sign-in`);
		},
	},
	emailVerification: {
		sendOnSignUp: true,
		sendVerificationEmail: async ({ user, url, token: _token }, _request) => {
			const webUrl = getWebUrl();
			const originalUrl = new URL(url);
			const callback = originalUrl.searchParams.get("callbackURL");
			const callbackURL = !callback || callback === "/" ? "/dashboard" : callback;
			const params = new URLSearchParams({ token: originalUrl.searchParams.get("token") ?? "", callbackURL });
			const verifyUrl = `${webUrl}/verify-email?${params.toString()}`;
			await sendVerificationEmail(user.email, verifyUrl);
		},
	},
});
