import "dotenv/config";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import type { AuthenticatedAuthType } from "@server/lib/auth/auth";
import { requireAuth } from "@server/lib/auth/auth";
import { createSignupInvite, getUsableSignupInviteByToken } from "@server/lib/auth/signup-invites";
import { sendSignupInviteEmail } from "@server/lib/email";
import { apiApp } from "@server/lib/platform/hono";
import { getWebUrl } from "@server/lib/platform/portless";
import { rateLimit } from "@server/lib/platform/rate-limit";
import { validationHook } from "@server/lib/platform/validators";
import { openApiErrorResponses, openApiJsonResponse } from "@server/schemas/common";
import {
	CreateSignupInviteBody,
	SignupInviteIdParam,
	SignupInviteListResponse,
	SignupInviteResponse,
	SignupInviteTokenQuery,
	SignupInviteVerificationResponse,
} from "@server/schemas/signup-invites";
import { and, desc, eq } from "drizzle-orm";
import type { Hono } from "hono";
import { describeRoute, validator as sValidator } from "hono-openapi";

function signupUrl(token: string) {
	const webUrl = getWebUrl();
	const url = new URL("/sign-up", webUrl);
	url.searchParams.set("invite", token);
	return url.toString();
}

const app = apiApp()
	.get(
		"/verify",
		describeRoute({
			description: "Verify that a signup invite token is usable before showing the signup form.",
			responses: {
				"200": openApiJsonResponse("Usable signup invite", SignupInviteVerificationResponse),
				...openApiErrorResponses([404]),
			},
		}),
		sValidator("query", SignupInviteTokenQuery, validationHook),
		async (c) => {
			const invite = await getUsableSignupInviteByToken(c.req.valid("query").token);
			if (!invite) {
				return c.json({ error: "Invite link is invalid or expired" }, 404);
			}

			return c.json({
				email: invite.email,
				expiresAt: invite.expiresAt,
			});
		},
	)
	.use("*", requireAuth)
	.get(
		"/",
		describeRoute({
			description: "List signup invites created by the authenticated human user.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Signup invites", SignupInviteListResponse),
				...openApiErrorResponses([401, 403]),
			},
		}),
		async (c) => {
			const user = c.get("user");
			if (user.role === "agent") {
				return c.json({ error: "Agent users cannot manage signup invites" }, 403);
			}

			const invites = await db
				.select({
					id: schema.accountSignupInvite.id,
					email: schema.accountSignupInvite.email,
					status: schema.accountSignupInvite.status,
					expiresAt: schema.accountSignupInvite.expiresAt,
					createdAt: schema.accountSignupInvite.createdAt,
					acceptedAt: schema.accountSignupInvite.acceptedAt,
				})
				.from(schema.accountSignupInvite)
				.where(eq(schema.accountSignupInvite.invitedByUserId, user.id))
				.orderBy(desc(schema.accountSignupInvite.createdAt));

			return c.json(invites);
		},
	)
	.post(
		"/",
		rateLimit({ name: "signup-invite-create", limit: 10, windowSeconds: 86400 }),
		describeRoute({
			description: "Create and email a signup invite for a human account.",
			security: [{ bearerAuth: [] }],
			responses: {
				"201": openApiJsonResponse("Signup invite created", SignupInviteResponse),
				...openApiErrorResponses([400, 401, 403]),
			},
		}),
		sValidator("json", CreateSignupInviteBody, validationHook),
		async (c) => {
			const user = c.get("user");
			if (user.role === "agent") {
				return c.json({ error: "Agent users cannot create signup invites" }, 403);
			}

			const invite = await createSignupInvite({
				email: c.req.valid("json").email,
				invitedByUserId: user.id,
			});

			await sendSignupInviteEmail(invite.email, signupUrl(invite.token), user.name);

			return c.json(
				{
					id: invite.id,
					email: invite.email,
					status: invite.status,
					expiresAt: invite.expiresAt,
					createdAt: invite.createdAt,
				},
				201,
			);
		},
	)
	.post(
		"/:id/revoke",
		describeRoute({
			description: "Revoke a pending signup invite created by the authenticated human user.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Signup invite revoked", SignupInviteResponse),
				...openApiErrorResponses([401, 403, 404]),
			},
		}),
		sValidator("param", SignupInviteIdParam, validationHook),
		async (c) => {
			const user = c.get("user");
			if (user.role === "agent") {
				return c.json({ error: "Agent users cannot revoke signup invites" }, 403);
			}

			const now = new Date();
			const [invite] = await db
				.update(schema.accountSignupInvite)
				.set({
					status: "revoked",
					reservedBy: null,
					reservedAt: null,
					updatedAt: now,
				})
				.where(
					and(
						eq(schema.accountSignupInvite.id, c.req.valid("param").id),
						eq(schema.accountSignupInvite.invitedByUserId, user.id),
						eq(schema.accountSignupInvite.status, "pending"),
					),
				)
				.returning({
					id: schema.accountSignupInvite.id,
					email: schema.accountSignupInvite.email,
					status: schema.accountSignupInvite.status,
					expiresAt: schema.accountSignupInvite.expiresAt,
					createdAt: schema.accountSignupInvite.createdAt,
					acceptedAt: schema.accountSignupInvite.acceptedAt,
				});

			if (!invite) {
				return c.json({ error: "Pending invite not found" }, 404);
			}

			return c.json(invite);
		},
	);

export default app as Hono<{ Variables: AuthenticatedAuthType }>;
