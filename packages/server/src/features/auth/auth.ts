import { apiKey } from "@better-auth/api-key";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { deleteManagedAvatar } from "@server/features/avatars/service";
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
import { APIError, createAuthMiddleware } from "better-auth/api";
import { admin, bearer, openAPI, organization, username } from "better-auth/plugins";
import { deviceAuthorization } from "better-auth/plugins/device-authorization";
import { eq } from "drizzle-orm";
import { agentAuthPlugin, yelloAgentFieldsPlugin } from "./agents";
import {
	denyDeviceSessionOutsideAllowlist,
	stampDeviceSessionClientId,
	yelloSessionFieldsPlugin,
} from "./device-sessions";

const deletedUserAvatars = new Map<string, Array<string | null>>();

export function rejectDirectProfileImageMutation(path: string, body: unknown) {
	if (
		(path === "/update-user" || path === "/sign-up/email") &&
		body &&
		typeof body === "object" &&
		Object.hasOwn(body, "image")
	) {
		throw new APIError("BAD_REQUEST", { message: "Use the Yello avatar upload API" });
	}
}

async function yelloAuthBeforeHook(ctx: Parameters<typeof denyDeviceSessionOutsideAllowlist>[0]) {
	rejectDirectProfileImageMutation(ctx.path, ctx.body);
	return denyDeviceSessionOutsideAllowlist(ctx);
}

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
		bearer(),
		openAPI(),
		username(),
		agentAuthPlugin,
		yelloAgentFieldsPlugin,
		yelloSessionFieldsPlugin,
		deviceAuthorization({
			verificationUri: `${getWebUrl()}/device/authorize`,
			validateClient: (clientId) => clientId === "yello-tui",
			// better-auth requires the schema key to be present (zod nonoptional bug); {} is a no-op merge.
			schema: {},
		}),
		apiKey([
			{
				configId: "default",
				defaultPrefix: "yl_",
			},
			{
				configId: "agent",
				defaultPrefix: "yle_",
				enableMetadata: true,
				enableSessionForAPIKeys: false,
				rateLimit: { enabled: false },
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
			allowUserToCreateOrganization: async (_user) => {
				// const subscription = await getSubscription(user.id);
				return true;
			},
		}),
		autumn({ customerScope: "user_and_organization" }),
	],
	databaseHooks: {
		user: {
			delete: {
				before: async (user) => {
					const agents = await db
						.select({ image: schema.agent.image })
						.from(schema.agent)
						.where(eq(schema.agent.userId, user.id));
					deletedUserAvatars.set(user.id, [user.image ?? null, ...agents.map((agent) => agent.image)]);
				},
				after: async (user) => {
					const images = deletedUserAvatars.get(user.id) ?? [];
					deletedUserAvatars.delete(user.id);
					await Promise.all(images.map(deleteManagedAvatar));
				},
			},
		},
		session: {
			create: { before: stampDeviceSessionClientId },
		},
	},
	hooks: {
		// Device-authorized (CLI/TUI) sessions may only call an allowlist of
		// auth endpoints; a leaked bearer token cannot reach account mutation,
		// admin, or device approval.
		before: createAuthMiddleware(yelloAuthBeforeHook),
		// Agent Auth registration is the ephemeral creation boundary. Keep the
		// native protocol and annotate only Yello's lifecycle and visibility.
		after: createAuthMiddleware(async (ctx) => {
			if (ctx.path !== "/agent/register") return;
			const returned = ctx.context.returned;
			if (returned instanceof APIError) return;
			const response =
				returned instanceof Response
					? await returned
							.clone()
							.json()
							.catch(() => null)
					: returned;
			const agentId = (response as { agent_id?: unknown } | undefined)?.agent_id;
			if (typeof agentId !== "string") return;
			await db
				.update(schema.agent)
				.set({
					kind: "ephemeral",
					isPublic: ctx.headers?.get("x-yello-agent-public") === "1",
					updatedAt: new Date(),
				})
				.where(eq(schema.agent.id, agentId));
		}),
	},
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
