import { getSafeRedirectTo } from "@better-auth-ui/core";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { authClient } from "@/lib/auth-client";
import { loadLegalStatus } from "@/lib/auth/legal";
import { LegalAcceptance } from "./-legal-acceptance";

export const Route = createFileRoute("/legal/accept")({
	validateSearch: (search) => ({ redirectTo: z.string().optional().catch(undefined).parse(search.redirectTo) }),
	beforeLoad: async ({ search, location }) => {
		const session = await authClient.getSession();

		if (!session.data) throw redirect({ href: `/auth/redirect?redirectTo=${encodeURIComponent(location.href)}` });
		const status = await loadLegalStatus();
		const requested = getSafeRedirectTo(search.redirectTo, window.location.origin);
		const pathname = new URL(requested, window.location.origin).pathname;
		const destination = pathname === "/" || pathname.startsWith("/legal/") ? "/dashboard" : requested;

		if (!status.published || status.accepted) throw redirect({ href: destination });

		return { status, destination };
	},
	component: LegalAcceptancePage,
});

function LegalAcceptancePage() {
	const { status, destination } = Route.useRouteContext();

	return <LegalAcceptance status={status} destination={destination} />;
}
