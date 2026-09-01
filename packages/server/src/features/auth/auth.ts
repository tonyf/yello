import { apiKey } from "@better-auth/api-key";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { canAddAgent, enqueueAgentBillingSync } from "@server/features/billing";
import {
	sendCollaboratorInviteEmail,
	sendEmail,
	sendResetPasswordEmail,
	sendVerificationEmail,
} from "@server/infra/email";
import { logger, serializeError } from "@server/infra/logger";
import { getPortlessTrustedOrigins, getWebUrl } from "@server/infra/portless";
import { DEFAULT_AGENT_CAPABILITIES } from "@yellobook/core/contracts";
import { autumn } from "autumn-js/better-auth";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { admin, openAPI, organization, username } from "better-auth/plugins";
import { deviceAuthorization } from "better-auth/plugins/device-authorization";
import { count, eq } from "drizzle-orm";
import { agentAuthPlugin, yelloAgentFieldsPlugin } from "./agents";

function decodeBearerClaims(headers: Headers | undefined): Record<string, unknown> | null {
	const payload = headers
		?.get("authorization")
		?.replace(/^Bearer /i, "")
		.split(".")[1];
	if (!payload) return null;
	try {
		return JSON.parse(Buffer.from(payload, "base64url").toString());
	} catch {
		return null;
	}
}

/**
 * The user whose agent quota gates this request, or null to pass through.
 * Billable agents come into existence exactly two ways: an owner approving a
 * capability request, and registration under a linked host whose default
 * capabilities auto-approve the agent. (request-capability needs no gate: the
 * plugin's bearer auth rejects pending agents, so its caller is always an
 * already-counted active agent.) The register case reads the host id from the
 * *unverified* bearer `iss` claim — the plugin verifies the signature
 * afterward, so a forged token at worst sees a 402 instead of its 401.
 */
async function agentQuotaSubject(ctx: {
	path: string;
	body?: { action?: unknown };
	headers?: Headers;
}): Promise<string | null> {
	if (ctx.path === "/agent/approve-capability" && ctx.body?.action === "approve") {
		// biome-ignore lint/suspicious/noExplicitAny: getSessionFromCtx wants the full endpoint context this narrowed type elides
		const session = await getSessionFromCtx(ctx as any);
		return session?.user.id ?? null;
	}
	if (ctx.path === "/agent/register") {
		return registeringHostOwnerId(ctx.headers);
	}
	return null;
}

/** The linked host's owning user for a /agent/register request, from the bearer `iss` claim. */
async function registeringHostOwnerId(headers: Headers | undefined): Promise<string | null> {
	const iss = decodeBearerClaims(headers)?.iss;
	if (typeof iss !== "string" || !iss) return null;
	const host =
		(await db.query.agentHost.findFirst({ where: { id: { eq: iss } } })) ??
		(await db.query.agentHost.findFirst({ where: { kid: { eq: iss } } }));
	return host?.userId ?? null;
}

function hasExactDefaultCapabilities(value: unknown): boolean {
	if (!Array.isArray(value) || !value.every((capability) => typeof capability === "string")) return false;
	if (value.length !== DEFAULT_AGENT_CAPABILITIES.length) return false;
	const requested = new Set(value);
	return DEFAULT_AGENT_CAPABILITIES.every((capability) => requested.has(capability));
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
			allowUserToCreateOrganization: async (_user) => {
				// const subscription = await getSubscription(user.id);
				return true;
			},
		}),
		autumn({ customerScope: "user_and_organization" }),
	],
	hooks: {
		// Registering under a linked host 402s at quota even when approval would
		// still be pending — better a fast failure than a pending agent the owner
		// can never approve. Quota reads aren't transactional with grant writes;
		// concurrent approvals can slip past by one and Autumn reconciliation
		// catches the drift.
		before: createAuthMiddleware(async (ctx) => {
			if (ctx.path === "/host/create") {
				const defaultCapabilities = (ctx.body as { default_capabilities?: unknown } | undefined)
					?.default_capabilities;
				if (defaultCapabilities !== undefined && !hasExactDefaultCapabilities(defaultCapabilities)) {
					throw new APIError("BAD_REQUEST", {
						message: "Hosts may only use Yello's default agent capabilities.",
					});
				}
			}
			const ownerId = await agentQuotaSubject(ctx);
			if (!ownerId) return;
			const [owned] = await db.select({ value: count() }).from(schema.agent).where(eq(schema.agent.userId, ownerId));
			if (!(await canAddAgent(ownerId, Number(owned?.value ?? 0)))) {
				throw new APIError("PAYMENT_REQUIRED", { message: "Agent limit reached for your plan." });
			}
		}),
		// Registration creates the agent row inside the plugin, so the Autumn
		// usage job enqueues here — the deletion counterpart lives in the agents
		// route. After hooks also run for failed endpoints (returned is the
		// APIError), and a failed enqueue must not fail a registration that
		// already committed: the reconcile-all script is the backstop.
		after: createAuthMiddleware(async (ctx) => {
			if (ctx.path !== "/agent/register") return;
			if (ctx.context.returned instanceof APIError) return;
			try {
				const ownerId = await registeringHostOwnerId(ctx.headers);
				if (ownerId) await enqueueAgentBillingSync(ownerId);
			} catch (error) {
				logger.warn("agent billing enqueue failed after registration", serializeError(error));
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
