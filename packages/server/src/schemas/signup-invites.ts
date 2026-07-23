import * as v from "valibot";

export const CreateSignupInviteBody = v.object({
	email: v.pipe(v.string(), v.email("Enter a valid email address")),
});

export const SignupInviteTokenQuery = v.object({
	token: v.pipe(v.string(), v.nonEmpty("Invite token is required")),
});

export const SignupInviteIdParam = v.object({
	id: v.pipe(v.string(), v.nonEmpty("id is required")),
});

export const SignupInviteVerificationResponse = v.object({
	email: v.string(),
	expiresAt: v.string(),
});

export const SignupInviteResponse = v.looseObject({
	id: v.string(),
	email: v.string(),
	status: v.string(),
	expiresAt: v.string(),
	createdAt: v.string(),
	acceptedAt: v.optional(v.nullable(v.string())),
});

export const SignupInviteListResponse = v.array(SignupInviteResponse);
