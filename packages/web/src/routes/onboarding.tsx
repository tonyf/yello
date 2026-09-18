import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { authClient } from "@/lib/auth-client";
import { ensureLegalAcceptance } from "@/lib/auth/legal";
import { needsProfile, profileDestination } from "@/lib/auth/profile-onboarding";
import { OnboardingPage } from "./-onboarding-page";

export const Route = createFileRoute("/onboarding")({
	validateSearch: (search) => ({
		redirectTo: z.string().optional().catch(undefined).parse(search.redirectTo),
		step: search.step === "cli" ? ("cli" as const) : undefined,
	}),
	beforeLoad: async ({ search, location }) => {
		const session = await authClient.getSession();

		if (!session.data) {
			throw redirect({ href: `/auth/redirect?redirectTo=${encodeURIComponent(location.href)}` });
		}

		const destination = profileDestination(search.redirectTo, window.location.origin);
		await ensureLegalAcceptance(location.href);

		if (!needsProfile(session.data.user) && search.step !== "cli") throw redirect({ href: destination });

		return { user: session.data.user, destination };
	},
	component: OnboardingPage,
});
