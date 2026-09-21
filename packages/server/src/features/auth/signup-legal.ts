import {
	LEGAL_VERSION,
	legalDocumentDigest,
	legalPublished,
	legalScope,
	recordTermsAcceptance,
} from "@server/features/legal";
import { captureServerUsage } from "@server/infra/server-usage";
import { APIError } from "better-auth/api";
import { z } from "zod";

type SignupContext = { path?: string; body?: unknown } | null;

const signupBody = z.object({
	legalAcceptance: z.strictObject({ version: z.string(), documentDigest: z.string() }).optional(),
});

function acceptedSignup(context: SignupContext) {
	if (context?.path !== "/sign-up/email" || !legalPublished()) return false;
	const parsed = signupBody.safeParse(context.body);

	if (!parsed.success)
		throw new APIError("BAD_REQUEST", { message: "Reload the signup page to review the current terms." });
	const acceptance = parsed.data.legalAcceptance;

	// Older clients may create accounts, but the existing acceptance gate still
	// requires their explicit agreement before using the service.
	if (!acceptance) return false;

	if (acceptance.version !== LEGAL_VERSION || acceptance.documentDigest !== legalDocumentDigest)
		throw new APIError("CONFLICT", { message: "The terms have changed. Reload the signup page." });

	return true;
}

export async function validateSignupLegalAcceptance(_user: { id: string }, context: SignupContext) {
	acceptedSignup(context);
}

export async function recordAccountCreation(user: { id: string }, context: SignupContext) {
	captureServerUsage({ event: "account_created" }, { userId: user.id });

	if (!acceptedSignup(context)) return;

	// Better Auth runs this after account creation commits. If evidence cannot be
	// saved, the normal acceptance gate remains closed; no agreement is inferred.
	await recordTermsAcceptance(legalScope(user.id), user.id, "sign_up_and_agree_to_terms");
}
