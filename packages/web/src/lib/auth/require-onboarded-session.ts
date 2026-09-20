import { redirect } from "@tanstack/react-router";
import { sessionQueryOptions } from "@/lib/auth-client";
import { queryClient } from "@/lib/query-client";
import { ensureLegalAcceptance, isAccountMaintenance } from "./legal";
import { needsProfile, onboardingURL } from "./profile-onboarding";

/** Shared guard for every protected page, including all dashboard descendants. */
export async function requireOnboardedSession(returnTo: string) {
	// fetchQuery reuses fresh sessions and awaits stale ones before deciding.
	let session = await queryClient.fetchQuery(sessionQueryOptions);

	if (!session.data) {
		// A cached signed-out response must not hide a recent sign-in.
		session = await queryClient.fetchQuery({ ...sessionQueryOptions, staleTime: 0 });
	}

	if (!session.data) {
		throw redirect({ href: `/auth/redirect?redirectTo=${encodeURIComponent(returnTo)}` });
	}

	await ensureLegalAcceptance(returnTo);

	if (!isAccountMaintenance(returnTo) && needsProfile(session.data.user)) {
		throw redirect({ href: onboardingURL(returnTo) });
	}

	return session.data;
}
