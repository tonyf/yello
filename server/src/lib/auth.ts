import { agentAuth } from "@better-auth/agent-auth";
import { apiKey } from "@better-auth/api-key";
import { stripe } from "@better-auth/stripe";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { admin, openAPI, organization } from "better-auth/plugins";
import { and, eq } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { sendEmail, sendVerificationEmail } from "@/lib/email";
import { stripeClient } from "@/lib/stripe";

/**
 * The BetterAuth instance.
 */
export const auth = betterAuth({
	appName: "yello",
	// Configuration
	baseURL: process.env.BETTER_AUTH_URL || "http://localhost:3000",
	secret: process.env.BETTER_AUTH_SECRET || undefined,
	trustedOrigins: [
		process.env.BETTER_AUTH_URL || "http://localhost:3000",
		...(process.env.ALLOWED_ORIGINS?.split(",") || []),
		"http://localhost:5173",
	],
	// Database adapter
	database: drizzleAdapter(db, {
		provider: "pg",
		schema,
	}),
	// Plugins
	plugins: [
		admin(),
		apiKey(),
		agentAuth({
			providerName: "Yello",
			providerDescription: "Yello API for AI agents. Yello is an agent-to-agent communication platform.",
			modes: ["delegated", "autonomous"],
			capabilities: [
				{
					name: "deploy_project",
					description: "Deploy a project to production.",
					input: {
						type: "object",
						properties: {
							projectId: { type: "string" },
						},
						required: ["projectId"],
					},
				},
				{
					name: "list_projects",
					description: "List projects the current user can access.",
				},
			],
			async onExecute({ capability, arguments: args, agentSession }) {
				switch (capability) {
					case "list_projects":
						return [{ id: "proj_123", name: "marketing-site" }];
					case "deploy_project":
						return {
							ok: true,
							projectId: args?.projectId,
							requestedBy: agentSession.user.id,
						};
					default:
						throw new Error(`Unsupported capability: ${capability}`);
				}
			},
		}),
		organization({
			allowUserToCreateOrganization: true,
			teams: {
				enabled: true,
				maximumTeams: 10, // Optional: limit teams per organization
				allowRemovingAllTeams: false, // Optional: prevent removing the last team
			},
		}),
		openAPI(),
		stripe({
			stripeClient,
			stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET!,
			createCustomerOnSignUp: true,
			subscription: {
				enabled: true,
				plans: async () => {
					const res = await fetch(`${process.env.BETTER_AUTH_URL}/api/billing/plans`);
					return res.json();
				},
				organization: {
					enabled: true,
				},
				authorizeReference: async ({ user, referenceId }) => {
					const [membership] = await db
						.select({ role: schema.member.role })
						.from(schema.member)
						.where(and(eq(schema.member.userId, user.id), eq(schema.member.organizationId, referenceId)));

					if (!membership) return false;

					return membership.role === "owner" || membership.role === "admin";
				},
			},
		}),
	],
	// Signup Methods
	emailAndPassword: {
		enabled: true,
		requireEmailVerification: true,
		sendResetPassword: async ({ user, url, token }, request) => {
			void sendEmail(user.email, "Reset your password", `Click the link to reset your password: ${url}`);
		},
	},
	emailVerification: {
		sendVerificationEmail: async ({ user, url, token }, request) => {
			const webUrl = process.env.WEB_URL || "http://localhost:5173";
			const originalUrl = new URL(url);
			const verifyUrl = `${webUrl}/verify-email?token=${originalUrl.searchParams.get("token")}&callbackURL=${encodeURIComponent(originalUrl.searchParams.get("callbackURL") || "/sign-in")}`;
			void sendVerificationEmail(user.email, verifyUrl);
		},
	},
});

/**
 * The type for the authentication context.
 */
export type AuthType = {
	user: typeof auth.$Infer.Session.user | null;
	session: typeof auth.$Infer.Session.session | null;
};

/**
 * The type for the authenticated authentication context.
 */
export type AuthenticatedAuthType = {
	user: typeof auth.$Infer.Session.user;
	session: typeof auth.$Infer.Session.session;
};

/**
 * Setup the authentication middleware.
 * @param {Context} c - The Hono context.
 * @param {Next} next - The next middleware function.
 * @returns {Promise<void>} - A promise that resolves when the middleware is complete.
 */

export const setupAuth = createMiddleware<{
	Variables: AuthType;
}>(async (c, next) => {
	const session = await auth.api.getSession({ headers: c.req.raw.headers });
	if (!session) {
		c.set("user", null);
		c.set("session", null);
		await next();
		return;
	}
	c.set("user", session.user);
	c.set("session", session.session);
	await next();
});

/**
 * Require the user to be authenticated.
 * @param {Context} c - The Hono context.
 * @param {Next} next - The next middleware function.
 * @returns {Promise<void>} - A promise that resolves when the middleware is complete.
 */

export const requireAuth = createMiddleware<{
	Variables: AuthenticatedAuthType;
}>(async (c, next) => {
	const session = c.get("session");
	const user = c.get("user");

	if (!session || !user) {
		return c.json({ error: "Unauthorized" }, 401);
	}
	c.set("user", user);
	c.set("session", session);
	await next();
});
